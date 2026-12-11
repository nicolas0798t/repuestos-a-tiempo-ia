import asyncio
import json
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.security import create_access_token, hash_password, require_roles, verify_password
from app.db.models import (AuditLog, CriticalityRequest, CycleCount, Notification,
                           PurchaseOrder, Receipt, Reservation, User)
from app.db.session import SessionLocal
from app.engine.criticality import DEFAULT_WEIGHTS, normalize_weights
from app.ingest.loader import find_default_excel, load_workbook, to_num
from app.services import store

router = APIRouter()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def _now_date() -> str:
    return datetime.now(timezone.utc).date().isoformat()


def _uid(prefix) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:10].upper()}"


def _revalidar(db, mid, accion):
    try:
        return store.validar_material(db, mid, accion)
    except Exception as e:
        print(f"[validar] {e}")
        return None


def _notif(db, roles, tipo, titulo, mensaje, mid, entidad, entidad_id):
    try:
        return store.notificar_evento(db, roles, tipo, titulo, mensaje, mid, entidad, entidad_id)
    except Exception as e:
        print(f"[notif] {e}")
        return []


def _material_desc(mid):
    m = next((x for x in store.state["base"] if x["id_material"] == str(mid).strip().upper()), {})
    return m


def _parse_weights(query):
    keys = ("w_utilidad", "w_demora", "w_precio", "w_riesgo")
    if not any(k in query for k in keys):
        return None
    return normalize_weights({k: float(query.get(k, DEFAULT_WEIGHTS[k])) for k in keys})


# ------------------------------------------------------------------ auth
@router.post("/api/auth/login")
def login(body: dict, db=Depends(get_db)):
    user = db.query(User).filter(User.username == (body.get("username") or "")).first()
    if not user or not user.activo or not verify_password(body.get("password") or "", user.password_hash):
        raise HTTPException(status_code=401, detail="Credenciales inválidas")
    token = create_access_token(user.username, user.rol)
    return {"ok": True, "access_token": token, "token_type": "bearer", "user": {"username": user.username, "rol": user.rol}}


@router.get("/api/auth/me")
def me(user=Depends(require_roles("bodega", "mantenimiento", "planificador", "admin"))):
    return {"ok": True, "user": user}


# ------------------------------------------------------------------ salud / estado
@router.get("/api/health")
def health():
    return {"ok": True, "service": "repuestos-a-tiempo-ia", "ts": datetime.now(timezone.utc).isoformat()}


@router.get("/api/bootstrap")
def bootstrap():
    return {"ok": True, **store.get_status()}


@router.get("/api/status")
def status():
    try:
        return {"ok": True, **store.get_status()}
    except Exception as e:
        return {"ok": True, "loaded": False, "error": str(e)}


@router.get("/api/ingest/status")
def ingest_status():
    return {"ok": True, **store.get_status()}


# ------------------------------------------------------------------ ingesta
@router.post("/api/ingest/load-default")
def load_default(db=Depends(get_db), user=Depends(require_roles("bodega"))):
    r = store.try_load_default(db)
    return {"ok": True, **r}


@router.post("/api/demo/reset")
def demo_reset(db=Depends(get_db), user=Depends(require_roles("admin", "bodega"))):
    return store.reset_demo(db)


async def _save_upload(file: UploadFile) -> Path:
    uploads = settings.data_path / "uploads"
    uploads.mkdir(parents=True, exist_ok=True)
    safe = "".join(c if c.isalnum() or c in "._-" else "_" for c in (file.filename or "archivo.xlsx"))
    dest = uploads / f"{int(time.time()*1000)}-{safe}"
    data = await file.read()
    dest.write_bytes(data)
    return dest


@router.post("/api/ingest/preview")
async def ingest_preview(file: UploadFile = File(...), user=Depends(require_roles("bodega"))):
    if not file.filename or not file.filename.lower().endswith((".xlsx", ".xls")):
        raise HTTPException(status_code=400, detail="Solo se permiten archivos Excel .xlsx/.xls")
    tmp = await _save_upload(file)
    try:
        wb = load_workbook(str(tmp))
        if not wb["sheets"].get("Catalogo"):
            raise ValueError("El Excel no contiene materiales en la hoja Catalogo")
        return {"ok": True, "file": {"name": file.filename, "size": tmp.stat().st_size}, "quality": wb["quality"]}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        try:
            tmp.unlink(missing_ok=True)
        except Exception:
            pass


@router.post("/api/ingest/upload")
async def ingest_upload(file: UploadFile = File(...), db=Depends(get_db), user=Depends(require_roles("bodega"))):
    if not file.filename or not file.filename.lower().endswith((".xlsx", ".xls")):
        raise HTTPException(status_code=400, detail="Solo se permiten archivos Excel .xlsx/.xls")
    tmp = await _save_upload(file)
    try:
        safe = "".join(c if c.isalnum() or c in "._-" else "_" for c in file.filename)
        dest = settings.data_path / safe
        try:
            dest.write_bytes(tmp.read_bytes())
        except Exception:
            pass
        status = store.load_from_path(str(tmp), db=db)
        alerts = len(store.get_inventory_alerts(db, "activa"))
        return {"ok": True, **status, "alerts_activas": alerts}
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        try:
            tmp.unlink(missing_ok=True)
        except Exception:
            pass


# ---- Job de carga con progreso observable ----
_jobs: dict = {}
_JOB_STAGES = [
    {"key": "recibido", "label": "Archivo recibido"},
    {"key": "lectura", "label": "Lectura y mapeo de hojas"},
    {"key": "base", "label": "Construcción de base (RCA, forecast, bootstrap, backtest)"},
    {"key": "seed", "label": "Órdenes de compra del Excel"},
    {"key": "validacion", "label": "Validación inicial (snapshots y alertas)"},
    {"key": "resumen", "label": "Resumen de subida"},
]


def _set_stage(job, key, status, detail=None):
    if status == "activa":
        for s in job["stages"]:
            if s["status"] == "activa" and s["key"] != key:
                s["status"] = "ok"
    s = next((x for x in job["stages"] if x["key"] == key), None)
    if s:
        s["status"] = status
        if detail:
            s["detail"] = detail
    job["updatedAt"] = datetime.now(timezone.utc).isoformat()


@router.post("/api/ingest/jobs", status_code=202)
async def ingest_job_create(file: UploadFile = File(...), user=Depends(require_roles("bodega"))):
    if any(j["status"] == "running" for j in _jobs.values()):
        raise HTTPException(status_code=409, detail="Ya hay una carga en curso")
    if not file.filename or not file.filename.lower().endswith((".xlsx", ".xls")):
        raise HTTPException(status_code=400, detail="Solo se permiten archivos Excel .xlsx/.xls")
    tmp = await _save_upload(file)
    job = {
        "id": f"JOB-{uuid.uuid4().hex[:8].upper()}", "status": "running",
        "file": {"name": file.filename, "size": tmp.stat().st_size},
        "stages": [{**s, "status": "pendiente", "detail": ""} for s in _JOB_STAGES],
        "quality": None, "result": None, "error": None,
        "startedAt": datetime.now(timezone.utc).isoformat(), "updatedAt": datetime.now(timezone.utc).isoformat(),
    }
    _jobs[job["id"]] = job
    while len(_jobs) > 20:
        oldest = next((k for k, v in _jobs.items() if v["status"] != "running"), None)
        if not oldest:
            break
        del _jobs[oldest]

    async def runner():
        t0 = time.time()
        db = SessionLocal()
        try:
            _set_stage(job, "recibido", "ok", f"Archivo {job['file']['name']} ({job['file']['size']//1024} KB) recibido")
            safe = "".join(c if c.isalnum() or c in "._-" else "_" for c in file.filename)
            dest = settings.data_path / safe
            try:
                dest.write_bytes(tmp.read_bytes())
            except Exception:
                pass
            _set_stage(job, "lectura", "activa", "Leyendo el workbook…")
            lectura_lines = []

            def on_progress(p):
                if p["stage"] == "lectura":
                    lectura_lines.append(p["detail"])
                    _set_stage(job, "lectura", "activa", " · ".join(lectura_lines))
                else:
                    _set_stage(job, p["stage"], "activa", p["detail"])

            status = await store.load_from_path_async(str(dest), db=db, on_progress=on_progress)
            for s in job["stages"]:
                if s["status"] == "activa":
                    s["status"] = "ok"
            job["quality"] = status.get("quality")
            alerts = len(store.get_inventory_alerts(db, "activa"))
            duration_ms = int((time.time() - t0) * 1000)
            job["result"] = {"counts": status.get("counts"), "alerts_activas": alerts, "durationMs": duration_ms, "sourceName": status.get("sourceName")}
            _set_stage(job, "resumen", "ok", f"Carga aplicada en {duration_ms/1000:.1f} s · {status.get('counts', {}).get('Catalogo', 0)} materiales · {alerts} alertas activas")
            job["status"] = "done"
        except Exception as e:
            job["status"] = "error"
            job["error"] = str(e)
            act = next((s for s in job["stages"] if s["status"] == "activa"), None)
            if act:
                act["status"] = "error"
        finally:
            try:
                tmp.unlink(missing_ok=True)
            except Exception:
                pass
            job["updatedAt"] = datetime.now(timezone.utc).isoformat()
            db.close()

    asyncio.create_task(runner())
    return {"ok": True, "jobId": job["id"]}


@router.get("/api/ingest/jobs/{job_id}")
def ingest_job_get(job_id: str, user=Depends(require_roles("bodega"))):
    job = _jobs.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job no encontrado")
    return {"ok": True, "job": job}


# ------------------------------------------------------------------ purchase orders
@router.get("/api/purchase-orders")
def list_pos(db=Depends(get_db)):
    return {"ok": True, "orders": store.get_open_pos_enriched(db)}


@router.post("/api/purchase-orders")
def create_po(body: dict, db=Depends(get_db), user=Depends(require_roles("planificador"))):
    id_material = body.get("id_material")
    cantidad = body.get("cantidad")
    if not id_material or not cantidad:
        raise HTTPException(status_code=400, detail="id_material y cantidad son requeridos")
    id_oc = body.get("id_oc") or _uid("OC-RT")
    if db.query(PurchaseOrder).filter(PurchaseOrder.id_oc == id_oc).first():
        raise HTTPException(status_code=400, detail=f"La OC {id_oc} ya existe")
    db.add(PurchaseOrder(
        id_oc=id_oc, id_material=id_material, id_proveedor=body.get("proveedor"),
        origen_compra=body.get("origen_compra") or body.get("origen") or "Recomendación IA",
        fecha_emision=_now_date(), fecha_prometida=body.get("fecha_prometida"),
        cantidad_ordenada=float(cantidad), cantidad_recibida=0,
        precio_unitario_cop=float(body.get("precio_unitario_cop") or 0), estado="Abierta", source="runtime"))
    db.commit()
    store.log_audit(db, body.get("usuario") or "planificador", body.get("rol") or "Planificador", "CREAR_OC",
                    "purchase_orders", id_oc, {"id_material": id_material, "cantidad": cantidad, "motivo": body.get("motivo")})
    val = _revalidar(db, id_material, "CREAR_OC")
    _notif(db, ["bodega"], "OC_POR_RECIBIR", "Nueva OC por recibir",
           f"OC {id_oc} creada: {cantidad} uds. de {id_material} (prometida {body.get('fecha_prometida') or 's/f'}).",
           id_material, "purchase_orders", id_oc)
    return {"ok": True, "id_oc": id_oc, "alertas_generadas": (val or {}).get("alertas_generadas", []),
            "alertas_resueltas": (val or {}).get("resueltas", [])}


@router.post("/api/purchase-orders/{oc_id}/receive")
def receive_po(oc_id: str, body: dict, db=Depends(get_db), user=Depends(require_roles("bodega"))):
    oc = db.query(PurchaseOrder).filter(PurchaseOrder.id_oc == oc_id).first()
    if not oc:
        raise HTTPException(status_code=404, detail="OC no encontrada")
    if oc.estado == "Recibida":
        raise HTTPException(status_code=400, detail="OC ya recibida")
    cantidad = float(body["cantidad"]) if body.get("cantidad") is not None else (to_num(oc.cantidad_ordenada) - to_num(oc.cantidad_recibida))
    if cantidad <= 0:
        raise HTTPException(status_code=400, detail="Cantidad inválida")
    fecha = _now_date()
    recibida_total = to_num(oc.cantidad_recibida) + cantidad
    oc.cantidad_recibida = recibida_total
    oc.fecha_recepcion = fecha
    oc.estado = "Recibida" if recibida_total >= to_num(oc.cantidad_ordenada) else "Abierta"
    if oc.fecha_emision:
        try:
            oc.lead_real_dias = (datetime.fromisoformat(fecha) - datetime.fromisoformat(str(oc.fecha_emision)[:10])).days
        except Exception:
            pass
    db.add(Receipt(id=_uid("RC"), id_oc=oc.id_oc, id_material=oc.id_material, cantidad=cantidad,
                   fecha_recepcion=fecha, usuario=body.get("usuario") or "bodega", notas=body.get("notas")))
    db.commit()
    store.log_audit(db, body.get("usuario") or "bodega", body.get("rol") or "Administrador de Bodega", "RECEPCION_OC",
                    "purchase_orders", oc.id_oc, {"cantidad": cantidad, "estado": oc.estado})
    val = _revalidar(db, oc.id_material, "RECEPCION_OC")
    _notif(db, ["planificador"], "RECEPCION_OC", "OC recibida",
           f"Bodega recibió {cantidad} uds. de {oc.id_material} (OC {oc.id_oc}, estado {oc.estado}). Stock y posición actualizados.",
           oc.id_material, "purchase_orders", oc.id_oc)
    return {"ok": True, "estado": oc.estado, "cantidad_recibida": recibida_total,
            "alertas_generadas": (val or {}).get("alertas_generadas", []), "alertas_resueltas": (val or {}).get("resueltas", [])}


# ------------------------------------------------------------------ analytics
@router.get("/api/kpis")
def kpis(horizon: float | None = None, budget_mcop: float | None = None,
         w_utilidad: float | None = None, w_demora: float | None = None, w_precio: float | None = None, w_riesgo: float | None = None,
         db=Depends(get_db)):
    q = {}
    for k, v in (("w_utilidad", w_utilidad), ("w_demora", w_demora), ("w_precio", w_precio), ("w_riesgo", w_riesgo)):
        if v is not None:
            q[k] = v
    comp = store.get_computed(db, _parse_weights(q), horizon, budget_mcop)
    return {"ok": True, "kpis": comp["kpis"], "weights": comp["weights"], "horizonYears": comp["horizonYears"],
            "budgetMcop": comp["budgetMcop"], "computedAt": comp["computedAt"]}


@router.get("/api/materials")
def materials(clase: str | None = None, nivel: str | None = None, q: str | None = None,
              horizon: float | None = None, budget_mcop: float | None = None,
              w_utilidad: float | None = None, w_demora: float | None = None, w_precio: float | None = None, w_riesgo: float | None = None,
              db=Depends(get_db)):
    qq = {}
    for k, v in (("w_utilidad", w_utilidad), ("w_demora", w_demora), ("w_precio", w_precio), ("w_riesgo", w_riesgo)):
        if v is not None:
            qq[k] = v
    comp = store.get_computed(db, _parse_weights(qq), horizon, budget_mcop)
    rows = comp["materials"]
    if clase:
        rows = [m for m in rows if str(m.get("clase") or "").upper() == clase.upper()]
    if nivel:
        rows = [m for m in rows if str(m.get("nivel_criticidad") or "").startswith(str(nivel))]
    if q:
        s = q.lower()
        rows = [m for m in rows if any(s in str(m.get(f) or "").lower() for f in ("id_material", "descripcion", "id_equipo", "tipo_equipo", "familia", "marca"))]
    return {"ok": True, "count": len(rows), "materials": rows, "weights": comp["weights"], "horizonYears": comp["horizonYears"]}


@router.get("/api/materials/{material_id}")
def material_detail(material_id: str, db=Depends(get_db)):
    detail = store.get_material_detail(db, material_id)
    if not detail:
        raise HTTPException(status_code=404, detail="Material no encontrado")
    return {"ok": True, **detail}


@router.get("/api/correlation")
def correlation(db=Depends(get_db)):
    comp = store.get_computed(db)
    return {"ok": True, **comp["correlation"]}


@router.get("/api/recommendations")
def recommendations(clase: str | None = None, nivel: str | None = None, onlySuggested: str | None = None,
                    horizon: float | None = None, budget_mcop: float | None = None,
                    w_utilidad: float | None = None, w_demora: float | None = None, w_precio: float | None = None, w_riesgo: float | None = None,
                    db=Depends(get_db)):
    qq = {}
    for k, v in (("w_utilidad", w_utilidad), ("w_demora", w_demora), ("w_precio", w_precio), ("w_riesgo", w_riesgo)):
        if v is not None:
            qq[k] = v
    comp = store.get_computed(db, _parse_weights(qq), horizon, budget_mcop)
    rows = comp["recommendations"]
    if clase:
        rows = [r for r in rows if str(r.get("clase") or "").upper() == clase.upper()]
    if nivel:
        rows = [r for r in rows if str(r.get("nivel_criticidad") or "").startswith(str(nivel))]
    if str(onlySuggested) == "true":
        rows = [r for r in rows if r["cantidad_sugerida"] > 0]
    return {"ok": True, "count": len(rows), "recommendations": rows, "optimizer": comp["optimizer"], "backtest": comp["backtest"]}


@router.get("/api/optimizer")
def optimizer(budget_mcop: float | None = None, db=Depends(get_db)):
    comp = store.get_computed(db, None, None, budget_mcop)
    return {"ok": True, "optimizer": comp["optimizer"], "budgetMcop": comp["budgetMcop"]}


@router.get("/api/backtest")
def backtest(db=Depends(get_db)):
    comp = store.get_computed(db)
    details = [{
        "id_material": m["id_material"], "descripcion": m.get("descripcion"), "clase": m.get("clase"),
        "mae_referencia": (m.get("backtest") or {}).get("mae_referencia"), "mae_ia": (m.get("backtest") or {}).get("mae_ia"),
        "wape_referencia": (m.get("backtest") or {}).get("wape_referencia"), "wape_ia": (m.get("backtest") or {}).get("wape_ia"),
        "suma_actual_test": (m.get("backtest") or {}).get("suma_actual_test"),
        "mejora_pct": (m.get("backtest") or {}).get("mejora_pct"), "metodo": (m.get("backtest") or {}).get("iaMethod"),
        "ok": (m.get("backtest") or {}).get("ok"),
    } for m in comp["materials"]]
    details = [d for d in details if d["ok"]]
    return {"ok": True, "aggregate": comp["backtest"], "details": details}


@router.get("/api/plans")
def plans(db=Depends(get_db)):
    rows = store.get_plans_view(db)
    return {"ok": True, "plans": rows, "pendientes": [p for p in rows if str(p.get("estado") or "").lower() == "pendiente"]}


@router.get("/api/dashboard")
def dashboard(db=Depends(get_db)):
    return {"ok": True, "dashboard": store.get_dashboard_extras(db)}


# ------------------------------------------------------------------ alertas de inventario
@router.get("/api/inventory-alerts")
def inventory_alerts(estado: str | None = None, db=Depends(get_db)):
    return {"ok": True, "alerts": store.get_inventory_alerts(db, estado)}


@router.post("/api/inventory-alerts/{alert_id}/resolve")
def resolve_alert(alert_id: str, body: dict = {}, db=Depends(get_db), user=Depends(require_roles("bodega"))):
    row = store.resolve_inventory_alert(db, alert_id, (body or {}).get("usuario") or "bodega")
    if not row:
        raise HTTPException(status_code=404, detail="Alerta no encontrada")
    return {"ok": True, "alert": row}


@router.post("/api/inventory/validate")
def validate_inventory(body: dict = {}, db=Depends(get_db), user=Depends(require_roles("planificador", "bodega"))):
    mid = (body or {}).get("id_material")
    result = store.validar_inventario(db, [mid] if mid else None, "REVALIDACION_MANUAL")
    return {"ok": True, **result}


# ------------------------------------------------------------------ notificaciones
@router.get("/api/notifications")
def notifications(rol: str | None = None, soloNoLeidas: str | None = None, limit: int = 50, db=Depends(get_db)):
    if rol and rol not in store.NOTIF_ROLES:
        raise HTTPException(status_code=400, detail="rol debe ser bodega, mantenimiento o planificador")
    solo = str(soloNoLeidas) == "true"
    return {"ok": True, "notifications": store.get_notifications(db, rol, solo, limit), "unread": store.unread_count(db, rol)}


@router.get("/api/notifications/unread-count")
def notif_unread(rol: str | None = None, db=Depends(get_db)):
    if rol and rol not in store.NOTIF_ROLES:
        raise HTTPException(status_code=400, detail="rol debe ser bodega, mantenimiento o planificador")
    return {"ok": True, "unread": store.unread_count(db, rol)}


@router.post("/api/notifications/read-all")
def notif_read_all(body: dict = {}, db=Depends(get_db)):
    rol = (body or {}).get("rol")
    if rol and rol not in store.NOTIF_ROLES:
        raise HTTPException(status_code=400, detail="rol debe ser bodega, mantenimiento o planificador")
    return {"ok": True, "unread": store.mark_all_notifications_read(db, rol)}


@router.post("/api/notifications/{notif_id}/read")
def notif_read(notif_id: str, db=Depends(get_db)):
    row = store.mark_notification_read(db, notif_id)
    if not row:
        raise HTTPException(status_code=404, detail="Notificación no encontrada")
    return {"ok": True, "notification": row}


# ------------------------------------------------------------------ ops: reservas
@router.get("/api/reservations")
def list_reservations(estado: str | None = None, db=Depends(get_db)):
    comp = store.get_computed(db) if store.state["loaded"] else {"materials": []}
    by_id = {m["id_material"]: m for m in comp["materials"]}
    rows = db.query(Reservation).order_by(Reservation.fecha_reserva.desc()).all()
    out = []
    for r in rows:
        d = store.row_dict(r)
        m = by_id.get(r.id_material) or {}
        d.update({"descripcion": m.get("descripcion"), "unidad": m.get("unidad"), "clase": m.get("clase")})
        out.append(d)
    if estado:
        out = [r for r in out if r["estado"] == estado]
    return {"ok": True, "reservations": out}


@router.post("/api/reservations")
def create_reservation(body: dict, db=Depends(get_db), user=Depends(require_roles("mantenimiento", "bodega"))):
    id_material, cantidad, ot = body.get("id_material"), body.get("cantidad"), body.get("ot")
    if not id_material or not cantidad or not ot:
        raise HTTPException(status_code=400, detail="id_material, cantidad y ot son requeridos")
    inv = store.get_live_inventory_map(db).get(str(id_material).strip().upper())
    if not inv:
        raise HTTPException(status_code=404, detail="Material no encontrado")
    qty = float(cantidad)
    if qty <= 0:
        raise HTTPException(status_code=400, detail="Cantidad debe ser > 0")
    if qty > inv["stock_libre"]:
        raise HTTPException(status_code=400, detail=f"Stock libre insuficiente ({inv['stock_libre']}). Disponible real = stock_fisico({inv['stock_fisico']}) - reservado_ot({inv['reservado_ot']}).")
    rid = _uid("RSV")
    db.add(Reservation(id=rid, id_material=str(id_material).strip().upper(), cantidad=qty, ot=str(ot),
                       tipo_ot=body.get("tipo_ot") or "Preventivo", solicitante=body.get("solicitante") or "mantenimiento",
                       estado="reservado", cantidad_consumida=0, fecha_reserva=datetime.now(timezone.utc).isoformat()))
    db.commit()
    store.log_audit(db, body.get("solicitante") or "mantenimiento", body.get("rol") or "Responsable Mantenimiento", "RESERVAR_OT",
                    "reservations", rid, {"id_material": id_material, "cantidad": qty, "ot": ot, "tipo_ot": body.get("tipo_ot")})
    val = _revalidar(db, id_material, "RESERVAR_OT")
    mat = _material_desc(id_material)
    _notif(db, ["bodega"], "RESERVA_PENDIENTE", "Reserva pendiente de despacho",
           f"{body.get('solicitante') or 'Mantenimiento'} reservó {qty} {mat.get('unidad') or ''} de {mat.get('descripcion') or id_material} para la OT {ot}.",
           id_material, "reservations", rid)
    return {"ok": True, "id": rid, "stock_libre_restante": inv["stock_libre"] - qty,
            "alertas_generadas": (val or {}).get("alertas_generadas", [])}


@router.post("/api/reservations/{rid}/dispatch")
def dispatch_reservation(rid: str, body: dict = {}, db=Depends(get_db), user=Depends(require_roles("bodega"))):
    r = db.query(Reservation).filter(Reservation.id == rid).first()
    if not r:
        raise HTTPException(status_code=404, detail="Reserva no encontrada")
    if r.estado != "reservado":
        raise HTTPException(status_code=400, detail=f"Reserva en estado {r.estado}")
    r.estado = "despachado"
    r.fecha_despacho = datetime.now(timezone.utc).isoformat()
    r.cantidad_consumida = float(r.cantidad)
    db.commit()
    store.log_audit(db, (body or {}).get("usuario") or "bodega", (body or {}).get("rol") or "Administrador de Bodega", "DESPACHO_RESERVA",
                    "reservations", r.id, {"id_material": r.id_material, "cantidad": r.cantidad, "ot": r.ot})
    val = _revalidar(db, r.id_material, "DESPACHO_RESERVA")
    _notif(db, ["mantenimiento"], "DESPACHO", "Material despachado",
           f"Bodega entregó {r.cantidad} uds. de {r.id_material} para la OT {r.ot}.", r.id_material, "reservations", r.id)
    return {"ok": True, "alertas_generadas": (val or {}).get("alertas_generadas", [])}


@router.post("/api/reservations/{rid}/close")
def close_reservation(rid: str, body: dict = {}, db=Depends(get_db), user=Depends(require_roles("mantenimiento"))):
    r = db.query(Reservation).filter(Reservation.id == rid).first()
    if not r:
        raise HTTPException(status_code=404, detail="Reserva no encontrada")
    if r.estado == "cerrado":
        raise HTTPException(status_code=400, detail="Reserva ya cerrada")
    if r.estado == "reservado":
        raise HTTPException(status_code=400, detail="Debe despacharse por bodega antes de cerrar consumo")
    consumida = float(body["cantidad_consumida"]) if (body or {}).get("cantidad_consumida") is not None else float(r.cantidad)
    if consumida < 0 or consumida > float(r.cantidad):
        raise HTTPException(status_code=400, detail="Cantidad consumida inválida")
    devuelto = float(r.cantidad) - consumida
    r.estado = "cerrado"
    r.fecha_cierre = datetime.now(timezone.utc).isoformat()
    r.cantidad_consumida = consumida
    r.notas = (body or {}).get("notas")
    db.commit()
    store.log_audit(db, (body or {}).get("usuario") or "mantenimiento", (body or {}).get("rol") or "Responsable Mantenimiento", "CIERRE_OT_CONSUMO",
                    "reservations", r.id, {"id_material": r.id_material, "reservada": r.cantidad, "consumida": consumida, "devuelto": devuelto})
    val = _revalidar(db, r.id_material, "CIERRE_OT_CONSUMO")
    _notif(db, ["planificador"], "CIERRE_CONSUMO", "Consumo real registrado",
           f"OT {r.ot}: consumidas {consumida} uds. de {r.id_material}; devueltas {devuelto} al stock libre.", r.id_material, "reservations", r.id)
    return {"ok": True, "devuelto": devuelto, "alertas_generadas": (val or {}).get("alertas_generadas", []),
            "alertas_resueltas": (val or {}).get("resueltas", [])}


# ------------------------------------------------------------------ ops: conteos
@router.get("/api/cycle-counts")
def list_counts(db=Depends(get_db)):
    by_id = {m["id_material"]: m for m in (store.get_computed(db)["materials"] if store.state["loaded"] else [])}
    rows = db.query(CycleCount).order_by(CycleCount.fecha.desc()).limit(200).all()
    return {"ok": True, "counts": [{**store.row_dict(r), "descripcion": (by_id.get(r.id_material) or {}).get("descripcion"),
                                    "unidad": (by_id.get(r.id_material) or {}).get("unidad")} for r in rows]}


@router.post("/api/cycle-counts")
def create_count(body: dict, db=Depends(get_db), user=Depends(require_roles("bodega"))):
    id_material, contado_raw, motivo = body.get("id_material"), body.get("stock_fisico_contado"), body.get("motivo")
    if not id_material or contado_raw is None or not motivo:
        raise HTTPException(status_code=400, detail="id_material, stock_fisico_contado y motivo son requeridos")
    inv = store.get_live_inventory_map(db).get(str(id_material).strip().upper())
    if not inv:
        raise HTTPException(status_code=404, detail="Material no encontrado")
    contado = float(contado_raw)
    sistema = inv["stock_fisico"]
    diferencia = contado - (inv["stock_base"] + inv["recibido"] - inv["despachado"])
    cid = _uid("CC")
    db.add(CycleCount(id=cid, id_material=str(id_material).strip().upper(), stock_sistema=sistema,
                      stock_fisico_contado=contado, diferencia=diferencia, motivo=str(motivo),
                      usuario=body.get("usuario") or "bodega", fecha=datetime.now(timezone.utc).isoformat()))
    db.commit()
    store.log_audit(db, body.get("usuario") or "bodega", body.get("rol") or "Administrador de Bodega", "CONTEO_CICLICO",
                    "cycle_counts", cid, {"id_material": id_material, "stock_sistema": sistema, "contado": contado, "diferencia": diferencia, "motivo": motivo})
    val = _revalidar(db, id_material, "CONTEO_CICLICO")
    if diferencia != 0:
        _notif(db, ["planificador"], "AJUSTE_INVENTARIO", "Ajuste de inventario",
               f"Conteo cíclico en {id_material}: sistema {sistema} → contado {contado} (diferencia {diferencia}). Motivo: {motivo}",
               id_material, "cycle_counts", cid)
    return {"ok": True, "id": cid, "diferencia": diferencia, "stock_nuevo": contado,
            "alertas_generadas": (val or {}).get("alertas_generadas", []), "alertas_resueltas": (val or {}).get("resueltas", [])}


# ------------------------------------------------------------------ ops: criticidad y audit
@router.get("/api/criticality-requests")
def list_crit_requests(db=Depends(get_db)):
    by_id = {m["id_material"]: m for m in (store.get_computed(db)["materials"] if store.state["loaded"] else [])}
    rows = db.query(CriticalityRequest).order_by(CriticalityRequest.fecha.desc()).all()
    return {"ok": True, "requests": [{**store.row_dict(r), "descripcion": (by_id.get(r.id_material) or {}).get("descripcion")} for r in rows]}


@router.post("/api/criticality-requests")
def create_crit_request(body: dict, db=Depends(get_db), user=Depends(require_roles("mantenimiento"))):
    id_material, clase_sol, motivo = body.get("id_material"), body.get("clase_solicitada"), body.get("motivo")
    if not id_material or not clase_sol or not motivo:
        raise HTTPException(status_code=400, detail="id_material, clase_solicitada y motivo requeridos")
    mat = _material_desc(id_material)
    rid = _uid("CR")
    db.add(CriticalityRequest(id=rid, id_material=str(id_material).strip().upper(), clase_actual=mat.get("clase"),
                              clase_solicitada=str(clase_sol).upper(), motivo=str(motivo),
                              solicitante=body.get("solicitante") or "mantenimiento", estado="pendiente",
                              fecha=datetime.now(timezone.utc).isoformat()))
    db.commit()
    store.log_audit(db, body.get("solicitante") or "mantenimiento", body.get("rol") or "Responsable Mantenimiento", "SOLICITUD_CAMBIO_CRITICIDAD",
                    "criticality_requests", rid, {"id_material": id_material, "clase_actual": mat.get("clase"), "clase_solicitada": clase_sol, "motivo": motivo})
    _notif(db, ["planificador"], "SOLICITUD_CRITICIDAD", "Solicitud de cambio de criticidad",
           f"{body.get('solicitante') or 'Mantenimiento'} solicita clase {str(clase_sol).upper()} para {id_material} (actual {mat.get('clase') or '-'}): {motivo}",
           id_material, "criticality_requests", rid)
    return {"ok": True, "id": rid, "estado": "pendiente",
            "note": "Solicitud registrada. Requiere validación técnica humana; no se aplica automáticamente."}


@router.post("/api/criticality-requests/{rid}/resolve")
def resolve_crit_request(rid: str, body: dict = {}, db=Depends(get_db), user=Depends(require_roles("planificador"))):
    estado = (body or {}).get("estado")
    if estado not in ("aprobada", "rechazada"):
        raise HTTPException(status_code=400, detail="estado debe ser aprobada o rechazada")
    req_row = db.query(CriticalityRequest).filter(CriticalityRequest.id == rid).first()
    if req_row:
        req_row.estado = estado
        req_row.fecha_resolucion = datetime.now(timezone.utc).isoformat()
        req_row.resolutor = (body or {}).get("resolutor") or "planificador"
        db.commit()
    store.log_audit(db, (body or {}).get("resolutor") or "planificador", (body or {}).get("rol") or "Planificador", "RESOLVER_CAMBIO_CRITICIDAD",
                    "criticality_requests", rid, {"estado": estado})
    if req_row and req_row.id_material:
        _notif(db, ["mantenimiento"], "RESOLUCION_CRITICIDAD", f"Solicitud de criticidad {estado}",
               f"El Planificador {estado} el cambio de clase para {req_row.id_material} (solicitada {req_row.clase_solicitada}).",
               req_row.id_material, "criticality_requests", rid)
    return {"ok": True}


@router.get("/api/audit")
def audit(db=Depends(get_db)):
    rows = db.query(AuditLog).order_by(AuditLog.id.desc()).limit(300).all()
    return {"ok": True, "events": [store.row_dict(r) for r in rows]}
