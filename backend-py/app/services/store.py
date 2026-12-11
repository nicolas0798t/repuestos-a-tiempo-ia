import asyncio
import json
import math
import uuid
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import func, select

from app.core.config import settings
from app.db.models import (AuditLog, CriticalityRequest, CycleCount, InventoryAlert,
                           InventorySnapshot, Notification, PurchaseOrder, Receipt,
                           Reservation)
from app.db.session import SessionLocal
from app.engine.backtest import aggregate_backtest, backtest_material
from app.engine.correlation import correlation_matrix
from app.engine.criticality import DEFAULT_WEIGHTS, compute_criticality, normalize_weights
from app.engine.forecast import bootstrap_lead_time_demand, prob_quiebre, select_forecast
from app.engine.formulas import (calc_pp, calc_rca, calc_sm, classify_series,
                                 cobertura_dias, is_abc, posicion_neta as pos_neta_fn,
                                 sugerencia_reposicion, clase_priority)
from app.engine.optimizer import build_optimization_items, knapsack01
from app.ingest.loader import find_default_excel, load_workbook, load_workbook_async, to_num

DEFAULT_BUDGET_MCOP = 319
NOTIF_ROLES = ["bodega", "mantenimiento", "planificador"]

state = {
    "loaded": False, "sourceName": None, "sourcePath": None, "loadedAt": None,
    "warnings": [], "quality": None, "sheets": None, "base": [], "lastComputed": None,
}


def uid(prefix="id") -> str:
    return f"{prefix}-{uuid.uuid4().hex[:10].upper()}"


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def src_sheets():
    return state["sheets"] or {"Catalogo": [], "Parametros": [], "Historico_mensual": [], "Compras": [], "Planes": [], "Guia": [], "Diccionario": []}


def row_dict(row):
    out = {}
    for c in row.__table__.columns:
        v = getattr(row, c.key)
        if isinstance(v, datetime):
            v = v.isoformat()
        out[c.key] = v
    return out


def log_audit(db, usuario, rol, accion, entidad, entidad_id, detalle=None):
    db.add(AuditLog(usuario=usuario or "sistema", rol=rol or "sistema", accion=accion, entidad=entidad,
                    entidad_id=str(entidad_id) if entidad_id is not None else None,
                    detalle=json.dumps(detalle, ensure_ascii=False) if detalle is not None else None))
    db.commit()


def get_status():
    return {
        "loaded": state["loaded"], "sourceName": state["sourceName"],
        "source": Path(state["sourcePath"]).name if state["sourcePath"] else state["sourceName"],
        "loadedAt": state["loadedAt"], "warnings": state["warnings"], "quality": state["quality"],
        "counts": ({k: len(src_sheets().get(k) or []) for k in ("Catalogo", "Parametros", "Historico_mensual", "Compras", "Planes", "Guia", "Diccionario")}
                   if state["loaded"] else None),
        "params": {"budgetMcop": DEFAULT_BUDGET_MCOP},
    }


def _group_by_id(rows):
    m = {}
    for r in rows or []:
        m.setdefault(str(r.get("id_material") or "").strip().upper(), []).append(r)
    return m


def _days_between(a, b):
    try:
        da = datetime.fromisoformat(str(a)[:10])
        db_ = datetime.fromisoformat(str(b)[:10])
        return (db_ - da).days
    except Exception:
        return None


def avg_delay_otif(purchases):
    received = [p for p in (purchases or []) if str(p.get("estado") or "").lower() == "recibida" and p.get("fecha_prometida") and p.get("fecha_recepcion")]
    on_time, delay_sum, counted = 0, 0.0, 0
    for p in received:
        d = _days_between(p["fecha_prometida"], p["fecha_recepcion"])
        if d is None:
            continue
        counted += 1
        if d <= 0:
            on_time += 1
        delay_sum += max(0, d)
    return {
        "otif_pct": round(on_time / len(received) * 100, 2) if received else 0,
        "retraso_promedio_dias": round(delay_sum / counted, 2) if counted else 0,
        "recibidas": len(received),
    }


def _lookups(sheets):
    hist = _group_by_id(sheets.get("Historico_mensual"))
    for arr in hist.values():
        arr.sort(key=lambda r: str(r.get("mes") or ""))
    return {
        "paramById": {str(p.get("id_material") or "").strip().upper(): p for p in (sheets.get("Parametros") or [])},
        "histById": hist,
        "comprasById": _group_by_id(sheets.get("Compras")),
        "planesById": _group_by_id(sheets.get("Planes")),
    }


def compute_base_material(cat, ctx):
    mid = str(cat.get("id_material") or "").strip().upper()
    par = ctx["paramById"].get(mid) or {}
    hist = ctx["histById"].get(mid) or []
    compras = ctx["comprasById"].get(mid) or []
    planes = ctx["planesById"].get(mid) or []
    pending = [p for p in planes if str(p.get("estado") or "").lower() == "pendiente"]

    pend_base = sum(max(0.0, to_num(c.get("cantidad_ordenada")) - to_num(c.get("cantidad_recibida")))
                    for c in compras if str(c.get("estado") or "").lower() not in ("recibida", "cancelada"))
    demora_cat = to_num(par.get("tiempo_entrega_dias", cat.get("tiempo_entrega_dias")))
    delay = avg_delay_otif(compras)
    demora_ef = demora_cat + delay["retraso_promedio_dias"]
    consumo3 = par.get("consumo_3_anios") or 0
    instalada = par.get("cantidad_instalada", cat.get("cantidad_instalada")) or 0
    tipo_cod = par.get("tipo_codigo") or cat.get("tipo_codigo")
    rca = calc_rca(cat.get("clase"), tipo_cod, consumo3, instalada)
    sum_f = lambda k: sum(to_num(r.get(k)) for r in hist)
    series = classify_series(hist)
    sel = select_forecast(hist, series)
    stock_base = to_num(par.get("stock_fisico"))
    boot = {"p50": 0, "p80": 0, "p90": 0, "p95": 0, "ropIA": 0}
    prob_q = 0.0
    if is_abc(cat.get("clase")):
        boot = bootstrap_lead_time_demand(hist, max(1.0, demora_ef), 1500)
        prob_q = prob_quiebre(boot.get("samples"), stock_base + pend_base)
    bt = backtest_material(hist)
    return {
        **cat,
        "id_material": mid,
        "clase": str(cat.get("clase") or "").strip().upper(),
        "clase_catalogo": str(cat.get("clase") or "").strip().upper(),
        "costo_unitario_cop": to_num(cat.get("costo_unitario_cop")),
        "cantidad_instalada": to_num(instalada),
        "consumo_3_anios": to_num(consumo3),
        "tipo_codigo": tipo_cod,
        "horizonte_anios": to_num(par.get("horizonte_anios"), 1) or 1,
        "stock_base": stock_base,
        "compras_pendientes_base": round(pend_base, 2),
        "rca": round(rca, 2),
        "demanda_60m": round(sum_f("demanda"), 2), "consumo_60m": round(sum_f("consumo"), 2),
        "faltantes_60m": round(sum_f("faltante"), 2), "entradas_60m": round(sum_f("entradas"), 2),
        "demanda_freq_60m": sum(1 for r in hist if to_num(r.get("demanda")) > 0),
        "demora_catalogo_dias": round(demora_cat, 2), "tiempo_entrega_dias": round(demora_cat, 2),
        "retraso_proveedor_dias": round(delay["retraso_promedio_dias"], 2),
        "demora_efectiva_dias": round(demora_ef, 2),
        "unidades_compradas_60m": round(sum(to_num(c.get("cantidad_ordenada")) for c in compras), 2),
        "serie_adi": series["adi"], "serie_cv2": series["cv2"], "serie_tipo": series["tipo"],
        "forecast_method": (sel["chosen"] or {}).get("method") or "SBA",
        "forecast_reason": sel.get("reason") or "",
        "forecast_monthly": round(to_num(sel["chosen"].get("forecastPerMonth")), 2),
        "demanda_pronosticada_12m": round(to_num(sel["chosen"].get("forecastPerMonth")) * 12, 2),
        "rop_ia": int(math.ceil(to_num(boot.get("ropIA")))) if is_abc(cat.get("clase")) else 0,
        "rop_p50": round(to_num(boot.get("p50")), 2), "rop_p70": round(to_num(boot.get("p80")), 2),
        "rop_p90": round(to_num(boot.get("p90")), 2), "rop_p95": round(to_num(boot.get("p95")), 2),
        "prob_quiebre_pct": round(prob_q * 100, 2),
        "tsb_obsolescencia": bool((sel.get("tsb") or {}).get("obsolescencia")),
        "planes_pendientes": len(pending),
        "backtest": bt,
    }


def build_base(on_progress=None):
    sheets = src_sheets()
    ctx = _lookups(sheets)
    catalogo = sheets.get("Catalogo") or []
    built = []
    for i, cat in enumerate(catalogo):
        built.append(compute_base_material(cat, ctx))
        if on_progress and (i + 1) % 25 == 0:
            on_progress({"procesados": i + 1, "total": len(catalogo)})
    state["base"] = built
    return built


async def build_base_async(sheets, on_progress=None):
    ctx = _lookups(sheets)
    catalogo = sheets.get("Catalogo") or []
    built = []
    for i, cat in enumerate(catalogo):
        built.append(compute_base_material(cat, ctx))
        if (i + 1) % 10 == 0:
            if on_progress:
                on_progress({"procesados": i + 1, "total": len(catalogo)})
            await asyncio.sleep(0)
    return built


def seed_excel_pos(db, compras):
    db.query(PurchaseOrder).filter(PurchaseOrder.source == "excel").delete(synchronize_session=False)
    db.commit()
    for c in compras or []:
        if not c.get("id_oc"):
            continue
        db.add(PurchaseOrder(
            id_oc=c["id_oc"], id_material=c.get("id_material"), id_proveedor=c.get("id_proveedor"),
            origen_compra=c.get("origen_compra"), id_plan=c.get("id_plan"),
            fecha_emision=c.get("fecha_emision"), fecha_prometida=c.get("fecha_prometida"),
            fecha_recepcion=c.get("fecha_recepcion"), cantidad_ordenada=to_num(c.get("cantidad_ordenada")),
            cantidad_recibida=to_num(c.get("cantidad_recibida")), precio_unitario_cop=to_num(c.get("precio_unitario_cop")),
            lead_real_dias=c.get("lead_real_dias"), estado=c.get("estado") or "Abierta", source="excel",
        ))
    db.commit()


def load_from_path(file_path, db=None, on_progress=None):
    wb = load_workbook(file_path, on_progress=lambda p: on_progress({"stage": "lectura", "detail": f"Hoja {p['sheet']}: {p['rows']} filas leídas y mapeadas"}) if on_progress else None)
    sheets = wb["sheets"]
    if not sheets.get("Catalogo"):
        raise ValueError("El Excel no contiene materiales en Catalogo")
    state["sheets"] = sheets
    state["loaded"] = True
    state["sourcePath"] = str(file_path)
    state["sourceName"] = Path(file_path).name
    state["loadedAt"] = now_iso()
    state["warnings"] = (wb.get("quality") or {}).get("warnings") or []
    state["quality"] = wb.get("quality")
    state["lastComputed"] = None
    build_base(on_progress=lambda p: on_progress({"stage": "base", "detail": f"Base: {p['procesados']}/{p['total']} materiales (RCA, pronóstico, bootstrap, backtest)"}) if on_progress else None)
    own = db is None
    db = db or SessionLocal()
    try:
        try:
            seed_excel_pos(db, sheets.get("Compras") or [])
        except Exception as e:
            print(f"[store] seed OCs: {e}")
        try:
            validar_inventario(db)
        except Exception as e:
            print(f"[store] validacion inicial: {e}")
    finally:
        if own:
            db.close()
    return get_status()


async def load_from_path_async(file_path, db=None, on_progress=None):
    def emit(stage, detail):
        if on_progress:
            on_progress({"stage": stage, "detail": detail})

    emit("lectura", "Leyendo el workbook y mapeando hojas/columnas…")
    wb = await load_workbook_async(file_path, on_progress=lambda p: emit("lectura", f"Hoja {p['sheet']}: {p['rows']} filas leídas y mapeadas"))
    sheets = wb["sheets"]
    if not sheets.get("Catalogo"):
        raise ValueError("El Excel no contiene materiales en Catalogo")
    emit("base", "Construyendo base: agregados 60m, RCA, pronóstico SBA/TSB, bootstrap y backtest…")
    built = await build_base_async(sheets, on_progress=lambda p: emit("base", f"Base: {p['procesados']}/{p['total']} materiales procesados (forecast + bootstrap + backtest)"))
    state["sheets"] = sheets
    state["loaded"] = True
    state["sourcePath"] = str(file_path)
    state["sourceName"] = Path(file_path).name
    state["loadedAt"] = now_iso()
    state["warnings"] = (wb.get("quality") or {}).get("warnings") or []
    state["quality"] = wb.get("quality")
    state["base"] = built
    state["lastComputed"] = None
    own = db is None
    db = db or SessionLocal()
    try:
        emit("seed", "Sembrando órdenes de compra del Excel en PostgreSQL…")
        try:
            seed_excel_pos(db, sheets.get("Compras") or [])
        except Exception as e:
            print(f"[store] seed OCs: {e}")
        emit("validacion", "Validación inicial: snapshots y alertas de inventario…")
        try:
            validar_inventario(db)
        except Exception as e:
            print(f"[store] validacion inicial: {e}")
        emit("validacion", "Validación inicial completada")
    finally:
        if own:
            db.close()
    return get_status()


def try_load_default(db=None):
    found = find_default_excel(settings.data_path)
    if not found:
        return {"loaded": False, "error": "No se encontro Excel en ./data"}
    st = load_from_path(found, db=db)
    return {"loaded": True, **st}


def reset_demo(db):
    db.query(Notification).delete(synchronize_session=False)
    db.query(InventorySnapshot).delete(synchronize_session=False)
    db.query(InventoryAlert).delete(synchronize_session=False)
    db.query(CriticalityRequest).delete(synchronize_session=False)
    db.query(CycleCount).delete(synchronize_session=False)
    db.query(Receipt).delete(synchronize_session=False)
    db.query(Reservation).delete(synchronize_session=False)
    db.query(PurchaseOrder).delete(synchronize_session=False)
    db.query(AuditLog).delete(synchronize_session=False)
    db.commit()
    state["sheets"] = None
    state["loaded"] = False
    state["base"] = []
    state["lastComputed"] = None
    r = try_load_default(db)
    return {"ok": True, **r}


# --------------------------------------------------------------- live
def get_live_inventory_map(db):
    items = {}
    for m in state["base"]:
        items[m["id_material"]] = {
            "id_material": m["id_material"], "stock_base": m["stock_base"],
            "stock_fisico": m["stock_base"], "reservado_ot": 0.0,
            "compras_pendientes_base": m["compras_pendientes_base"],
            "recibido": 0.0, "despachado": 0.0,
        }
    if not state["loaded"]:
        return items
    events = []
    for r in db.query(Receipt).all():
        events.append({"fecha": str(r.fecha_recepcion or ""), "tipo": "receipt", "id_material": r.id_material, "qty": to_num(r.cantidad)})
    for r in db.query(Reservation).filter(Reservation.estado.in_(("despachado", "cerrado"))).all():
        events.append({"fecha": str(r.fecha_despacho or r.fecha_reserva or ""), "tipo": "consumo", "id_material": r.id_material, "qty": to_num(r.cantidad_consumida)})
    for c in db.query(CycleCount).all():
        events.append({"fecha": str(c.fecha or ""), "tipo": "conteo", "id_material": c.id_material, "qty": to_num(c.stock_fisico_contado)})
    events.sort(key=lambda e: e["fecha"])
    for e in events:
        it = items.get(e["id_material"])
        if not it:
            continue
        if e["tipo"] == "receipt":
            it["stock_fisico"] += e["qty"]; it["recibido"] += e["qty"]
        elif e["tipo"] == "consumo":
            it["stock_fisico"] -= e["qty"]; it["despachado"] += e["qty"]
        else:
            it["stock_fisico"] = e["qty"]
    for r in db.query(Reservation).filter(Reservation.estado == "reservado").all():
        if r.id_material in items:
            items[r.id_material]["reservado_ot"] += to_num(r.cantidad)
    pend_rows = (db.query(PurchaseOrder.id_material, func.sum(PurchaseOrder.cantidad_ordenada - PurchaseOrder.cantidad_recibida).label("pend"))
                 .filter(PurchaseOrder.estado == "Abierta").group_by(PurchaseOrder.id_material).all())
    db_pend = {mid: to_num(p) for mid, p in pend_rows}
    for it in items.values():
        it["stock_fisico"] = round(it["stock_fisico"], 2)
        it["compras_pendientes"] = round(db_pend.get(it["id_material"], 0.0) if pend_rows else it["compras_pendientes_base"], 2)
        it["stock_libre"] = round(it["stock_fisico"] - it["reservado_ot"], 2)
        it["posicion_neta"] = round(pos_neta_fn(it["stock_fisico"], it["compras_pendientes"], it["reservado_ot"]), 2)
    return items


# --------------------------------------------------------------- computed
def get_computed(db, weights_input=None, horizon_years=None, budget_mcop_input=None):
    weights = normalize_weights(weights_input or DEFAULT_WEIGHTS)
    budget_mcop = float(budget_mcop_input) if budget_mcop_input is not None and str(budget_mcop_input) != "" else DEFAULT_BUDGET_MCOP
    try:
        budget_mcop = float(budget_mcop)
    except Exception:
        budget_mcop = DEFAULT_BUDGET_MCOP
    horizon_override = float(horizon_years) if horizon_years is not None and str(horizon_years) != "" else None

    if not state["loaded"]:
        return {"materials": [], "recommendations": [], "weights": weights, "horizonYears": horizon_override,
                "budgetMcop": budget_mcop, "correlation": {"variables": [], "matrix": [], "top": [], "pairsCount": 0},
                "optimizer": {"selected": [], "totalCost": 0, "totalValue": 0, "budget": budget_mcop * 1000000},
                "backtest": {"materials": 0, "mae_referencia": None, "mae_ia": None, "mejora_pct": None}, "kpis": None,
                "computedAt": now_iso()}

    live = get_live_inventory_map(db)
    planes_by_id = _group_by_id(src_sheets().get("Planes"))

    def pending_qty(mid):
        return sum(to_num(p.get("cantidad_planificada")) for p in (planes_by_id.get(mid) or []) if str(p.get("estado") or "").lower() == "pendiente")

    mats = []
    for m in state["base"]:
        lv = live.get(m["id_material"]) or {"stock_fisico": m["stock_base"], "reservado_ot": 0.0,
                                            "compras_pendientes": m["compras_pendientes_base"], "stock_libre": m["stock_base"]}
        horizonte = horizon_override if horizon_override is not None else (m.get("horizonte_anios") or 1)
        pp = sm = 0
        if is_abc(m["clase"]):
            pp = calc_pp(m["rca"], m["demora_catalogo_dias"])["pp_operativo"]
            sm = calc_sm(m["rca"], pp, horizonte)
        pos_net = lv.get("posicion_neta", round(pos_neta_fn(lv["stock_fisico"], lv["compras_pendientes"], lv["reservado_ot"]), 2))
        deficit = max(0.0, (pp - pos_net) if is_abc(m["clase"]) else (pending_qty(m["id_material"]) - lv["stock_libre"]))
        mats.append({
            **m,
            "horizonte_vigente": horizonte,
            "stock_fisico": lv["stock_fisico"], "reservado_ot": lv["reservado_ot"], "stock_libre": lv["stock_libre"],
            "compras_pendientes": lv["compras_pendientes"],
            "posicion_inventario": round(lv["stock_fisico"] + lv["compras_pendientes"], 2),
            "posicion_neta": pos_net, "pp_operativo": pp, "sm_vigente": sm,
            "deficit_cobertura": round(deficit, 2),
            "cantidad_planificada_pendiente": round(pending_qty(m["id_material"]), 2),
            "cobertura_dias": round(cobertura_dias(pos_net, m["rca"]), 2),
            "requiere_validacion_tecnica": m["clase"] in ("A", "B") and to_num(m.get("demanda_60m")) == 0,
            "valor_inventario": round(lv["stock_fisico"] * m["costo_unitario_cop"], 2),
        })

    crit = compute_criticality(mats, weights)
    mats = crit["materials"]
    mats.sort(key=lambda x: x["id_material"])
    correlation = correlation_matrix(mats)

    compras_by_plan = {}
    for c in src_sheets().get("Compras") or []:
        if c.get("id_plan"):
            compras_by_plan.setdefault(c["id_plan"], []).append(c)

    def earliest_pending(mid):
        pend = sorted([p for p in (planes_by_id.get(mid) or []) if str(p.get("estado") or "").lower() == "pendiente"],
                      key=lambda p: str(p.get("fecha_programada") or ""))
        return pend[0] if pend else None

    recs = []
    for m in mats:
        posicion_ej = round(m["stock_fisico"] + m["compras_pendientes"], 2)
        requiere_val = bool(m.get("requiere_validacion_tecnica"))
        plan0 = earliest_pending(m["id_material"])
        if is_abc(m["clase"]):
            sug = sugerencia_reposicion(m["clase"], posicion_ej, m["pp_operativo"], m["sm_vigente"])
            cantidad = sug["cantidad_sugerida"]
            if sug["dispara"]:
                decision = "COMPRA URGENTE" if posicion_ej <= 0 else "REORDENAR"
                motivo = f"Posición de inventario {posicion_ej} <= PP {m['pp_operativo']}; sugerido = SM {m['sm_vigente']} - posición."
            elif m["sm_vigente"] > 0 and m["stock_fisico"] > m["sm_vigente"]:
                decision, motivo = "SOBRESTOCK", "Stock físico por encima del stock máximo (SM)."
            else:
                decision, motivo = "SIN ACCION", "Posición suficiente frente a política/RCA."
        else:
            cantidad = max(0, math.ceil(m["cantidad_planificada_pendiente"] - m["stock_libre"]))
            compras_plan = compras_by_plan.get(plan0["id_plan"], []) if plan0 else []
            detalle = (f"Plan {plan0['id_plan']} ({str(plan0.get('fecha_programada') or '')[:10]}): requiere {to_num(plan0.get('cantidad_planificada'))} {m.get('unidad') or ''}; "
                       f"pendiente total {round(m['cantidad_planificada_pendiente'],2)}; disponible neto {round(m['stock_libre'],2)}. "
                       + (f"Compra(s) asociada(s): {', '.join(c.get('id_oc') or '' for c in compras_plan)}." if compras_plan else "Sin compra asociada al próximo plan.")) if plan0 else "Sin plan pendiente."
            if cantidad > 0:
                decision, motivo = "COMPRAR SEGUN PLAN", f"Material D/E sin PP/SM permanente. {detalle} Déficit neto {cantidad}: revisar plan y fecha antes de comprar."
            else:
                decision, motivo = "PLANIFICADO", f"Material D/E gestionado por plan; sin déficit neto actual. {detalle}"
        if requiere_val:
            motivo += " Clase A/B sin demanda observada en 60 meses: NO eliminar ni degradar automáticamente; requiere validación técnica humana."
        if m.get("tsb_obsolescencia") and cantidad > 0:
            motivo += " Señal TSB de posible obsolescencia: validar antes de comprar."
        recs.append({
            "id_material": m["id_material"], "descripcion": m.get("descripcion"), "clase": m["clase"], "unidad": m.get("unidad"),
            "familia": m.get("familia"), "id_equipo": m.get("id_equipo"), "tipo_equipo": m.get("tipo_equipo"),
            "id_proveedor": m.get("id_proveedor"), "costo_unitario_cop": m["costo_unitario_cop"],
            "demora_efectiva_dias": m["demora_efectiva_dias"], "demora_catalogo_dias": m["demora_catalogo_dias"],
            "stock_fisico": m["stock_fisico"], "stock_libre": m["stock_libre"], "compras_pendientes": m["compras_pendientes"],
            "posicion_inventario": posicion_ej, "posicion_neta": m["posicion_neta"],
            "pp_operativo": m["pp_operativo"], "sm_vigente": m["sm_vigente"],
            "demanda_pronosticada_12m": m.get("demanda_pronosticada_12m"), "demanda_60m": m.get("demanda_60m"),
            "rop_ia": m.get("rop_ia"), "prob_quiebre_pct": m.get("prob_quiebre_pct"),
            "score_criticidad": m.get("score_criticidad"), "nivel_criticidad": m.get("nivel_criticidad"), "u_utilidad": m.get("u_utilidad"),
            "requiere_validacion_tecnica": requiere_val,
            "fecha_proximo_plan": (plan0 or {}).get("fecha_programada"),
            "cantidad_sugerida": cantidad, "costo_total_sugerido": round(cantidad * m["costo_unitario_cop"], 2),
            "decision": decision, "decision_label": decision, "motivo_accion": motivo, "metodo_forecast": m.get("forecast_method"),
        })

    def _sort_key(r):
        de = not is_abc(r["clase"])
        return (1 if de else 0,
                str(r.get("fecha_proximo_plan") or "9999") if de else "",
                -(to_num(r.get("score_criticidad"))),
                -clase_priority(r["clase"]),
                r["id_material"])
    recs.sort(key=_sort_key)

    optimizer = knapsack01(build_optimization_items(recs, only_suggested=True), budget_mcop * 1000000)
    sel_ids = {s["id_material"] for s in (optimizer.get("selected") or [])}
    for r in recs:
        r["seleccionada_optimizacion"] = r["id_material"] in sel_ids

    bt_agg = aggregate_backtest([{"backtest": m.get("backtest")} for m in mats])
    kpis = compute_kpis(mats, recs, bt_agg)
    comp = {"materials": mats, "recommendations": recs, "weights": weights, "horizonYears": horizon_override,
            "budgetMcop": budget_mcop, "correlation": correlation, "optimizer": optimizer,
            "backtest": bt_agg, "kpis": kpis, "computedAt": now_iso()}
    state["lastComputed"] = comp
    return comp


def compute_kpis(mats, recs, bt_agg):
    delay = avg_delay_otif(src_sheets().get("Compras") or [])
    active = [m for m in mats if is_abc(m["clase"])]
    total_value = sum(to_num(m.get("valor_inventario")) for m in mats)
    return {
        "valor_inventario_mcop": round(total_value / 1000000, 2),
        "valor_inventario_cop": round(total_value, 2),
        "total_materiales": len(mats),
        "skus_criticos": sum(1 for m in mats if str(m.get("nivel_criticidad") or "").startswith(("1", "2"))),
        "skus_criticos_extremos": sum(1 for m in mats if str(m.get("nivel_criticidad") or "").startswith("1")),
        "skus_bajo_pp": sum(1 for m in active if m["posicion_neta"] < m["pp_operativo"]),
        "skus_stockout_risk": sum(1 for m in active if m["posicion_neta"] <= 0),
        "skus_sobre_stock": sum(1 for m in active if m["sm_vigente"] > 0 and m["stock_fisico"] > m["sm_vigente"]),
        "capital_inmovilizado_mcop": round(sum((m["stock_fisico"] - m["sm_vigente"]) * m["costo_unitario_cop"] for m in active
                                                if m["sm_vigente"] > 0 and m["stock_fisico"] > m["sm_vigente"]) / 1000000, 2),
        "otif_pct": delay["otif_pct"], "retraso_promedio_dias": delay["retraso_promedio_dias"],
        "ordenes_sugeridas": sum(1 for r in recs if r["cantidad_sugerida"] > 0),
        "backtest_global_mae": bt_agg.get("mae_ia"), "backtest_global_mape": None,
        "mejora_vs_referencia_pct": bt_agg.get("mejora_pct"),
    }


def get_material_detail(db, mid):
    comp = get_computed(db)
    m = next((x for x in comp["materials"] if x["id_material"] == str(mid).strip().upper()), None)
    if not m:
        return None
    mid_u = str(mid).strip().upper()
    s = src_sheets()
    hist = sorted([r for r in (s.get("Historico_mensual") or []) if str(r.get("id_material") or "").strip().upper() == mid_u], key=lambda r: str(r.get("mes") or ""))
    compras = [r for r in (s.get("Compras") or []) if str(r.get("id_material") or "").strip().upper() == mid_u]
    planes = [p for p in get_plans_view(db) if str(p.get("id_material") or "").strip().upper() == mid_u]
    audit = []
    try:
        audit = [row_dict(r) for r in db.query(AuditLog).filter((AuditLog.entidad_id == mid_u) | (AuditLog.detalle.like(f"%{mid_u}%"))).order_by(AuditLog.id.desc()).limit(30).all()]
    except Exception:
        pass
    rec = next((r for r in comp["recommendations"] if r["id_material"] == mid_u), None)
    return {"material": m, "historico": hist, "compras": compras, "planes": planes, "audit": audit,
            "planDecision": None, "recommendation": rec, "backtest": m.get("backtest")}


def get_plans_view(db):
    comp = get_computed(db)
    by_id = {m["id_material"]: m for m in comp["materials"]}
    compras_by_plan = {}
    for c in src_sheets().get("Compras") or []:
        if c.get("id_plan"):
            compras_by_plan.setdefault(c["id_plan"], []).append(c)
    out = []
    for p in src_sheets().get("Planes") or []:
        m = by_id.get(str(p.get("id_material") or "").strip().upper())
        req = to_num(p.get("cantidad_planificada"))
        disponible = (m["stock_libre"] if is_abc(m["clase"]) else m["stock_fisico"]) if m else 0
        deficit = max(0.0, req - disponible)
        out.append({
            **p, "descripcion": (m or {}).get("descripcion") or "", "unidad": (m or {}).get("unidad") or "",
            "id_equipo": (m or {}).get("id_equipo"), "tipo_equipo": (m or {}).get("tipo_equipo"),
            "clase": (m or {}).get("clase"), "stock_fisico": (m or {}).get("stock_fisico"),
            "stock_libre": (m or {}).get("stock_libre"), "disponible_neto": round(disponible, 2),
            "faltante_neto": round(deficit, 2), "tiene_deficit": deficit > 0,
            "score_criticidad": (m or {}).get("score_criticidad"), "nivel_criticidad": (m or {}).get("nivel_criticidad"),
            "compras_asociadas": [{"id_oc": c.get("id_oc"), "estado": c.get("estado"), "cantidad_ordenada": c.get("cantidad_ordenada"),
                                   "cantidad_recibida": c.get("cantidad_recibida"), "fecha_prometida": c.get("fecha_prometida")}
                                  for c in compras_by_plan.get(p.get("id_plan"), [])],
        })
    out.sort(key=lambda p: str(p.get("fecha_programada") or ""))
    return out


def get_open_pos_enriched(db):
    by_id = {m["id_material"]: m for m in state["base"]}
    rows = db.query(PurchaseOrder).all()
    rows.sort(key=lambda o: (0 if o.estado == "Abierta" else 1, str(o.fecha_prometida or "")))
    out = []
    for o in rows:
        m = by_id.get(o.id_material) or {}
        d = row_dict(o)
        d.update({"descripcion": m.get("descripcion") or o.id_material, "unidad": m.get("unidad") or "",
                  "clase": m.get("clase") or "", "costo_unitario_cop": to_num(o.precio_unitario_cop) or to_num(m.get("costo_unitario_cop"))})
        out.append(d)
    return out


def get_dashboard_extras(db):
    comp = get_computed(db)
    mats = comp["materials"]
    s = src_sheets()
    bajo = en_rango = sobre = plan_de = 0
    for m in mats:
        if not is_abc(m["clase"]):
            plan_de += 1
        elif m["posicion_neta"] < m["pp_operativo"]:
            bajo += 1
        elif m["sm_vigente"] > 0 and m["stock_fisico"] > m["sm_vigente"]:
            sobre += 1
        else:
            en_rango += 1
    donut = [{"name": "En rango", "value": en_rango, "color": "#10B981"},
             {"name": "Bajo mínimo", "value": bajo, "color": "#F59E0B"},
             {"name": "Sobre máximo", "value": sobre, "color": "#3B82F6"},
             {"name": "Planificado D/E", "value": plan_de, "color": "#94A3B8"}]
    abc = [m for m in mats if is_abc(m["clase"])]
    disponibilidad = round(sum(1 for m in abc if m["posicion_neta"] >= m["pp_operativo"]) / len(abc) * 100, 2) if abc else 0
    hist = s.get("Historico_mensual") or []
    last_month = max((str(h.get("mes") or "") for h in hist), default=None)
    last_rows = [h for h in hist if h.get("mes") == last_month]
    entradas30 = round(sum(to_num(h.get("entradas")) for h in last_rows), 2)
    salidas30 = round(sum(to_num(h.get("consumo")) for h in last_rows), 2)
    total_dem = sum(to_num(h.get("demanda")) for h in hist)
    total_falt = sum(to_num(h.get("faltante")) for h in hist)
    nivel_servicio = round(max(0.0, min(100.0, (total_dem - total_falt) / total_dem * 100)), 2) if total_dem > 0 else 100
    inmovil = [m for m in mats if m["clase"] in ("A", "B") and to_num(m.get("demanda_60m")) == 0 and to_num(m.get("stock_fisico")) > 0]
    capital_inmov = round(sum(m["stock_fisico"] * m["costo_unitario_cop"] for m in inmovil) / 1000000, 2)

    by_mes = {}
    for h in hist:
        mes = str(h.get("mes") or "")[:7]
        if not mes:
            continue
        g = by_mes.setdefault(mes, {"mes": mes, "entradas": 0.0, "salidas": 0.0})
        g["entradas"] += to_num(h.get("entradas")); g["salidas"] += to_num(h.get("consumo"))
    monthly = [dict(g, entradas=round(g["entradas"], 2), salidas=round(g["salidas"], 2)) for _, g in sorted(by_mes.items())][-6:]

    persisted_all = get_inventory_alerts(db, "activa")
    alerts_activas_total = len(persisted_all)
    persisted = [{"id": f"persist-{r['id']}", "alert_id": r["id"], "persistente": True, "material": r["id_material"],
                  "titulo": r["titulo"], "detalle": r["detalle"], "delta": r.get("valor_nuevo") or "",
                  "tipo": "critico" if r["severidad"] == "critico" else "medio" if r["severidad"] == "medio" else "alto"}
                 for r in persisted_all[:12]]
    alerts = list(persisted)
    ya = {a["material"] for a in persisted}
    low_pp = sorted([m for m in abc if m["posicion_neta"] < m["pp_operativo"] and m["id_material"] not in ya],
                    key=lambda m: m["posicion_neta"] - m["pp_operativo"])[:3]
    for m in low_pp:
        alerts.append({"id": f"a-{m['id_material']}", "material": m["id_material"],
                       "titulo": f"{m.get('descripcion')} bajo punto de pedido",
                       "detalle": f"Posición neta {round(m['posicion_neta'],2)} < PP {m['pp_operativo']} (clase {m['clase']}).",
                       "delta": f"{round(m['posicion_neta'] - m['pp_operativo'],2)} u",
                       "tipo": "critico" if m["posicion_neta"] <= 0 else "alto"})
    today = datetime.now(timezone.utc).date().isoformat()
    late = db.query(PurchaseOrder).filter(PurchaseOrder.estado == "Abierta", PurchaseOrder.fecha_prometida != None,
                                          PurchaseOrder.fecha_prometida < today).all()
    if late:
        po = late[0]
        mm = next((x for x in mats if x["id_material"] == po.id_material), {})
        alerts.append({"id": "a-po", "material": po.id_material,
                       "titulo": f"OC {po.id_oc} atrasada ({(mm or {}).get('descripcion') or po.id_material})",
                       "detalle": f"Prometida {str(po.fecha_prometida)[:10]}. {len(late)} OC(s) abiertas atrasadas.",
                       "delta": f"+{len(late)} OC", "tipo": "alto"})

    movements = []
    for r in db.query(Receipt).order_by(Receipt.fecha_recepcion.desc()).limit(12).all():
        movements.append({"fecha": r.fecha_recepcion, "material": r.id_material, "tipo": "Entrada", "cantidad": to_num(r.cantidad),
                          "ubicacion": "Recepción", "responsable": r.usuario or "Bodega", "ref": r.id_oc})
    for r in db.query(Reservation).order_by(Reservation.fecha_reserva.desc()).limit(12).all():
        movements.append({"fecha": str(r.fecha_despacho or r.fecha_reserva or "")[:16], "material": r.id_material,
                          "tipo": "Reserva" if r.estado == "reservado" else "Salida",
                          "cantidad": to_num(r.cantidad) if r.estado == "reservado" else -to_num(r.cantidad_consumida),
                          "ubicacion": r.ot, "responsable": r.solicitante or "Mantenimiento", "ref": r.id})
    for c in db.query(CycleCount).order_by(CycleCount.fecha.desc()).limit(12).all():
        movements.append({"fecha": str(c.fecha or "")[:16], "material": c.id_material, "tipo": "Ajuste", "cantidad": to_num(c.diferencia),
                          "ubicacion": "Conteo cíclico", "responsable": c.usuario or "Bodega", "ref": c.id})
    if len(movements) < 8 and last_rows:
        for h in [x for x in last_rows if to_num(x.get("entradas")) > 0 or to_num(x.get("consumo")) > 0][:8 - len(movements)]:
            movements.append({"fecha": last_month, "material": h.get("id_material"),
                              "tipo": "Entrada" if to_num(h.get("entradas")) > 0 else "Consumo",
                              "cantidad": to_num(h.get("entradas")) if to_num(h.get("entradas")) > 0 else -abs(to_num(h.get("consumo"))),
                              "ubicacion": "Histórico mensual", "responsable": "Sistema", "ref": last_month})
    movements.sort(key=lambda x: str(x.get("fecha") or ""), reverse=True)

    planes = get_plans_view(db)
    return {
        "donut": donut, "statusDistribution": donut, "donutTotal": len(mats),
        "totalStock": round(sum(m["stock_fisico"] for m in mats), 2),
        "entradas30": entradas30, "salidas30": salidas30, "lastMonth": last_month,
        "disponibilidadPct": disponibilidad, "nivelServicioPct": nivel_servicio,
        "equiposCount": len({m.get("id_equipo") for m in mats if m.get("id_equipo")}),
        "inmovilCount": len(inmovil), "inmovilizadoCount": len(inmovil), "capitalInmovilizadoMcop": capital_inmov,
        "sugABC": sum(1 for r in comp["recommendations"] if is_abc(r["clase"]) and r["cantidad_sugerida"] > 0),
        "alertsActivasTotal": alerts_activas_total,
        "planesDeficitCount": sum(1 for p in planes if p["tiene_deficit"] and str(p.get("estado") or "").lower() == "pendiente"),
        "alerts": alerts, "movements": movements[:12], "monthlyFlow": monthly,
        "ubicaciones": [
            {"zona": "Zona A", "nombre": "Críticos A/B", "total": sum(1 for m in mats if m["clase"] in ("A", "B")), "color": "#EF4444"},
            {"zona": "Zona B", "nombre": "Rotación C", "total": sum(1 for m in mats if m["clase"] == "C"), "color": "#3B82F6"},
            {"zona": "Zona C", "nombre": "Plan / Parada D-E", "total": sum(1 for m in mats if m["clase"] in ("D", "E")), "color": "#8B5CF6"},
        ],
    }


# --------------------------------------------------------------- validación y notificaciones
def _nivel_num(nivel) -> int:
    try:
        return int(str(nivel or "").strip()[0])
    except Exception:
        return 4


def _severidad_desde_nivel(nivel):
    n = _nivel_num(nivel)
    return "critica" if n <= 1 else "alta" if n == 2 else "media" if n == 3 else "baja"


def notificar_evento(db, roles_destino, tipo, titulo, mensaje, id_material=None, entidad=None, entidad_id=None):
    if not state["loaded"]:
        return []
    comp = state.get("lastComputed") or get_computed(db)
    m = next((x for x in comp["materials"] if x["id_material"] == str(id_material or "").strip().upper()), None) if id_material else None
    nivel = _nivel_num(m["nivel_criticidad"]) if m else None
    severidad = _severidad_desde_nivel(nivel) if m else "info"
    ids = []
    for rol in roles_destino or []:
        if rol not in NOTIF_ROLES:
            continue
        nid = uid("NT")
        db.add(Notification(id=nid, rol_destino=rol, tipo=tipo, titulo=titulo, mensaje=mensaje,
                            id_material=str(id_material).strip().upper() if id_material else None,
                            clase=(m or {}).get("clase"), nivel_criticidad=nivel,
                            score=round(to_num((m or {}).get("score_criticidad")), 2) if m else None,
                            severidad=severidad, entidad=entidad, entidad_id=str(entidad_id) if entidad_id else None))
        ids.append(nid)
    if ids:
        db.commit()
    return ids


def validar_inventario(db, material_ids=None, accion=None):
    if not state["loaded"]:
        return {"validados": 0, "alertas_generadas": [], "resueltas": []}
    comp = get_computed(db)
    rank_by_id = {r["id_material"]: i + 1 for i, r in enumerate(comp["recommendations"])}
    rec_by_id = {r["id_material"]: r for r in comp["recommendations"]}
    by_id = {m["id_material"]: m for m in comp["materials"]}
    targets = [by_id[str(x).strip().upper()] for x in material_ids if str(x).strip().upper() in by_id] if material_ids else comp["materials"]

    generadas, resueltas = [], []

    def activa_existe(mid, tipo):
        return db.query(InventoryAlert).filter(InventoryAlert.id_material == mid, InventoryAlert.tipo == tipo,
                                               InventoryAlert.estado == "activa").first() is not None

    def crear(m, tipo, titulo, detalle, severidad, valor_nuevo):
        if activa_existe(m["id_material"], tipo):
            return
        aid = uid("AL")
        db.add(InventoryAlert(id=aid, id_material=m["id_material"], tipo=tipo, titulo=titulo, detalle=detalle,
                              severidad=severidad, estado="activa", valor_nuevo=str(valor_nuevo), accion=accion))
        db.commit()
        generadas.append({"id": aid, "id_material": m["id_material"], "tipo": tipo, "titulo": titulo, "severidad": severidad})
        roles = (["planificador", "bodega"] if tipo in ("BAJO_PP", "SOBRE_MAXIMO")
                 else ["bodega", "mantenimiento"] if tipo in ("SIN_STOCK_FISICO", "SIN_STOCK_LIBRE") else ["planificador"])
        try:
            notificar_evento(db, roles, f"ALERTA_{tipo}", titulo, detalle, m["id_material"], "inventory_alerts", aid)
        except Exception:
            pass

    def resolver(mid, tipo):
        rows = db.query(InventoryAlert).filter(InventoryAlert.id_material == mid, InventoryAlert.tipo == tipo,
                                               InventoryAlert.estado == "activa").all()
        for r in rows:
            r.estado = "resuelta"; r.resuelta_en = datetime.now(timezone.utc); r.resuelta_por = "sistema"
            resueltas.append(r.id)
        if rows:
            db.commit()

    fmt = lambda x: "-" if x is None else str(round(to_num(x), 2))
    for m in targets:
        prev_row = db.query(InventorySnapshot).filter(InventorySnapshot.id_material == m["id_material"]).first()
        prev = row_dict(prev_row) if prev_row else None
        cur = {"stock_fisico": m["stock_fisico"], "stock_libre": m["stock_libre"],
               "posicion_inventario": m["posicion_inventario"], "posicion_neta": m["posicion_neta"],
               "pp_operativo": m["pp_operativo"], "sm_vigente": m["sm_vigente"],
               "score_criticidad": m.get("score_criticidad"), "nivel_criticidad": m.get("nivel_criticidad"),
               "rank": rank_by_id.get(m["id_material"])}
        rec = rec_by_id.get(m["id_material"])
        if is_abc(m["clase"]) and cur["pp_operativo"] > 0:
            bajo = cur["posicion_neta"] <= cur["pp_operativo"]
            bajo_antes = (to_num(prev["posicion_neta"]) <= to_num(prev["pp_operativo"])) if prev else False
            if bajo and not bajo_antes:
                crear(m, "BAJO_PP", f"{m.get('descripcion')} bajo punto de pedido",
                      f"Posición neta {fmt(cur['posicion_neta'])} <= PP {fmt(cur['pp_operativo'])} (físico {fmt(cur['stock_fisico'])} + abiertas {fmt(m['compras_pendientes'])} − reservado {fmt(m['reservado_ot'])}; posición ejercicio {fmt(cur['posicion_inventario'])}). Cantidad sugerida: {fmt((rec or {}).get('cantidad_sugerida'))} {m.get('unidad') or ''}.",
                      "critico" if cur["posicion_neta"] <= 0 else "alto", f"{fmt(cur['posicion_neta'])} u")
            if not bajo and activa_existe(m["id_material"], "BAJO_PP"):
                resolver(m["id_material"], "BAJO_PP")
            sobre = cur["sm_vigente"] > 0 and cur["stock_fisico"] > cur["sm_vigente"]
            sobre_antes = bool(prev and to_num(prev.get("sm_vigente")) > 0 and to_num(prev.get("stock_fisico")) > to_num(prev.get("sm_vigente")))
            if sobre and not sobre_antes:
                crear(m, "SOBRE_MAXIMO", f"{m.get('descripcion')} sobre el stock máximo",
                      f"Stock físico {fmt(cur['stock_fisico'])} > SM {fmt(cur['sm_vigente'])} (exceso {fmt(cur['stock_fisico']-cur['sm_vigente'])} {m.get('unidad') or ''}).",
                      "medio", f"{fmt(cur['stock_fisico'])} u")
            if not sobre and activa_existe(m["id_material"], "SOBRE_MAXIMO"):
                resolver(m["id_material"], "SOBRE_MAXIMO")

        sin_libre = cur["stock_libre"] <= 0 and cur["stock_fisico"] > 0
        sin_libre_antes = bool(prev and to_num(prev.get("stock_libre")) <= 0 and to_num(prev.get("stock_fisico")) > 0)
        if sin_libre and not sin_libre_antes:
            crear(m, "SIN_STOCK_LIBRE", f"{m.get('descripcion')} sin stock libre",
                  f"Stock libre {fmt(cur['stock_libre'])} (físico {fmt(cur['stock_fisico'])} − reservado {fmt(m['reservado_ot'])}). No se pueden crear nuevas reservas sobre este material.",
                  "alto", f"{fmt(cur['stock_libre'])} u")
        if not sin_libre and activa_existe(m["id_material"], "SIN_STOCK_LIBRE"):
            resolver(m["id_material"], "SIN_STOCK_LIBRE")

        sin_fisico = cur["stock_fisico"] <= 0
        sin_fisico_antes = bool(prev and to_num(prev.get("stock_fisico")) <= 0)
        if sin_fisico and not sin_fisico_antes:
            crear(m, "SIN_STOCK_FISICO", f"{m.get('descripcion')} sin stock físico",
                  f"Stock físico {fmt(cur['stock_fisico'])} {m.get('unidad') or ''}. Posición (con abiertas) {fmt(cur['posicion_inventario'])}.",
                  "critico", f"{fmt(cur['stock_fisico'])} u")
        if not sin_fisico and activa_existe(m["id_material"], "SIN_STOCK_FISICO"):
            resolver(m["id_material"], "SIN_STOCK_FISICO")

        if prev:
            if _nivel_num(cur["nivel_criticidad"]) < _nivel_num(prev.get("nivel_criticidad")):
                crear(m, "CRITICIDAD_ESCALA", f"{m.get('descripcion')} subió de criticidad",
                      f"Nivel {prev.get('nivel_criticidad')} → {cur['nivel_criticidad']} (score {fmt(prev.get('score_criticidad'))} → {fmt(cur['score_criticidad'])}). Revisar prioridad en la cola del Planificador.",
                      "critico" if _nivel_num(cur["nivel_criticidad"]) <= 2 else "alto", cur["nivel_criticidad"])
            if cur["rank"] is not None and cur["rank"] <= 10 and (prev.get("rank") is None or to_num(prev.get("rank")) > 10):
                crear(m, "TOP_PRIORIDAD", f"{m.get('descripcion')} entró al Top 10 de prioridad",
                      f"Posición {prev.get('rank')} → {cur['rank']} en la cola de prioridad (score {fmt(cur['score_criticidad'])}, clase {m['clase']}). Cantidad sugerida: {fmt((rec or {}).get('cantidad_sugerida'))} {m.get('unidad') or ''}.",
                      "alto", f"#{cur['rank']}")

        snap = prev_row or InventorySnapshot(id_material=m["id_material"])
        for k, v in cur.items():
            setattr(snap, k, v)
        snap.updated_at = datetime.now(timezone.utc)
        db.add(snap)
        db.commit()

    if generadas or resueltas:
        try:
            log_audit(db, "sistema", "Sistema", "VALIDAR_INVENTARIO", "inventory_alerts", accion or "revalidacion",
                      {"generadas": len(generadas), "resueltas": len(resueltas), "validados": len(targets)})
        except Exception:
            pass
    return {"validados": len(targets), "alertas_generadas": generadas, "resueltas": resueltas}


def validar_material(db, id_material, accion=None):
    return validar_inventario(db, [id_material], accion)


def get_inventory_alerts(db, estado=None):
    q = db.query(InventoryAlert)
    if estado:
        q = q.filter(InventoryAlert.estado == estado)
    rows = q.order_by(InventoryAlert.creada_en.desc()).all()
    by_id = {m["id_material"]: m for m in state["base"]}
    out = []
    for r in rows:
        d = row_dict(r)
        d["descripcion"] = (by_id.get(r.id_material) or {}).get("descripcion") or r.id_material
        d["unidad"] = (by_id.get(r.id_material) or {}).get("unidad") or ""
        out.append(d)
    return out


def resolve_inventory_alert(db, alert_id, usuario="bodega"):
    row = db.query(InventoryAlert).filter(InventoryAlert.id == alert_id).first()
    if not row:
        return None
    if row.estado != "activa":
        return row_dict(row)
    row.estado = "resuelta"
    row.resuelta_en = datetime.now(timezone.utc)
    row.resuelta_por = usuario
    db.commit()
    db.refresh(row)
    return row_dict(row)


def get_notifications(db, rol=None, solo_no_leidas=False, limit=50):
    lim = max(1, min(200, int(limit or 50)))
    q = db.query(Notification)
    if rol in NOTIF_ROLES:
        q = q.filter(Notification.rol_destino == rol)
    if solo_no_leidas:
        q = q.filter(Notification.leida == False)  # noqa: E712
    rows = q.order_by(Notification.creada_en.desc()).limit(lim).all()
    out = []
    for r in rows:
        d = row_dict(r)
        d["leida"] = bool(r.leida)
        out.append(d)
    return out


def unread_count(db, rol=None):
    q = db.query(func.count(Notification.id)).filter(Notification.leida == False)  # noqa: E712
    if rol in NOTIF_ROLES:
        q = q.filter(Notification.rol_destino == rol)
    return int(q.scalar() or 0)


def mark_notification_read(db, nid):
    row = db.query(Notification).filter(Notification.id == nid).first()
    if not row:
        return None
    if not row.leida:
        row.leida = True
        row.leida_en = datetime.now(timezone.utc)
        db.commit()
        db.refresh(row)
    d = row_dict(row)
    d["leida"] = True
    return d


def mark_all_notifications_read(db, rol=None):
    q = db.query(Notification).filter(Notification.leida == False)  # noqa: E712
    if rol in NOTIF_ROLES:
        q = q.filter(Notification.rol_destino == rol)
    q.update({"leida": True, "leida_en": datetime.now(timezone.utc)}, synchronize_session=False)
    db.commit()
    return unread_count(db, rol)
