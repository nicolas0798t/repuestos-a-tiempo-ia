import difflib
import re
import unicodedata
from datetime import date, datetime
from pathlib import Path

from openpyxl import load_workbook as oxl_load_workbook

EXPECTED = {
    "Catalogo": ["id_material", "descripcion", "numero_parte", "marca", "familia", "unidad", "clase", "id_equipo", "tipo_equipo", "critico_operativo", "critico_proceso", "tipo_codigo", "fecha_alta", "cantidad_instalada", "tiempo_entrega_dias", "costo_unitario_cop", "id_proveedor"],
    "Parametros": ["id_material", "clase", "tipo_codigo", "cantidad_instalada", "consumo_3_anios", "factor_estimado", "tiempo_entrega_dias", "horizonte_anios", "rata_anual", "pp_teorico", "sm_1_anio", "sm_2_anios", "punto_pedido", "stock_maximo", "fecha_vigencia", "stock_fisico", "compras_pendientes", "posicion_inventario"],
    "Historico_mensual": ["mes", "id_material", "stock_inicial", "entradas", "demanda", "consumo", "faltante", "stock_final", "en_transito_final", "pp_historico", "sm_historico"],
    "Compras": ["id_oc", "id_material", "id_proveedor", "origen_compra", "id_plan", "fecha_emision", "fecha_prometida", "fecha_recepcion", "cantidad_ordenada", "cantidad_recibida", "precio_unitario_cop", "lead_real_dias", "estado"],
    "Planes": ["id_plan", "id_material", "tipo_plan", "fecha_planificacion", "fecha_programada", "cantidad_planificada", "estado", "fecha_ejecucion", "fecha_cancelacion"],
    "Diccionario": ["Hoja", "Campo", "Definición"],
    "Guia": [],
}


def _norm(s) -> str:
    s = str(s or "").strip().lower()
    s = unicodedata.normalize("NFD", s)
    s = "".join(c for c in s if unicodedata.category(c) != "Mn")
    return re.sub(r"[^a-z0-9]", "", s)


def to_num(v, default=0.0):
    if v is None or v == "":
        return default
    if isinstance(v, (int, float)):
        return float(v)
    raw = str(v).strip()
    if re.match(r"^-?\d{1,3}(\.\d{3})+(,\d+)?$", raw):
        try:
            return float(raw.replace(".", "").replace(",", "."))
        except ValueError:
            return default
    clean = re.sub(r"[^0-9eE+\-.]", "", raw.replace(",", "."))
    try:
        return float(clean)
    except ValueError:
        return default


def parse_date(v):
    if v is None or v == "":
        return None
    if isinstance(v, datetime):
        return v.date().isoformat()
    if isinstance(v, date):
        return v.isoformat()
    if isinstance(v, (int, float)):
        base = datetime(1899, 12, 30)
        d = base + __import__("datetime").timedelta(days=float(v))
        return d.date().isoformat() if 1990 < d.year < 2100 else None
    s = str(v).strip()
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", s)
    if m:
        return s[:10]
    m = re.match(r"^(\d{2})[\/\-](\d{2})[\/\-](\d{4})$", s)
    if m:
        return f"{m.group(3)}-{m.group(2)}-{m.group(1)}"
    try:
        return datetime.fromisoformat(s).date().isoformat()
    except ValueError:
        return None


def is_yes(v) -> bool:
    return _norm(v) in ("si", "s", "yes", "y", "1", "true", "x")


def map_sheet_name(name):
    n = _norm(name)
    for key in ("catalogo", "parametros", "historicomensual", "compras", "planes", "diccionario", "guia"):
        if key in n:
            return {"historicomensual": "Historico_mensual"}.get(key, key.capitalize() if key != "historicomensual" else "Historico_mensual")
    # Diccionario/Guia conservan capitalización canónica
    return {"diccionario": "Diccionario", "guia": "Guia"}.get(n, name)


def _map_columns(headers, expected):
    norm_expected = {_norm(e): e for e in expected}
    mapping, details = {}, []
    used = set()
    for h in headers:
        nh = _norm(h)
        target = norm_expected.get(nh)
        if not target:
            best, best_r = None, 0.0
            for ne, e in norm_expected.items():
                if e in used:
                    continue
                ratio = difflib.SequenceMatcher(None, nh, ne).ratio()
                if ratio > best_r:
                    best, best_r = e, ratio
            if best_r >= 0.62:
                target = best
        status = "mapeado" if target else "no_encontrado"
        details.append({"header": str(h), "field": target, "status": status})
        if target and target not in used:
            mapping[h] = target
            used.add(target)
    return mapping, details


def _str(v):
    return "" if v is None else str(v).strip()


def cast_catalogo(r):
    return {**r,
            "id_material": _str(r.get("id_material")), "descripcion": _str(r.get("descripcion")),
            "numero_parte": _str(r.get("numero_parte")), "marca": _str(r.get("marca")), "familia": _str(r.get("familia")),
            "unidad": _str(r.get("unidad")).upper(), "clase": _str(r.get("clase")).upper(),
            "id_equipo": _str(r.get("id_equipo")), "tipo_equipo": _str(r.get("tipo_equipo")),
            "critico_operativo": "Sí" if is_yes(r.get("critico_operativo")) else "No",
            "critico_proceso": "Sí" if is_yes(r.get("critico_proceso")) else "No",
            "tipo_codigo": "Nuevo" if "nuevo" in _str(r.get("tipo_codigo")).lower() else "Existente",
            "fecha_alta": parse_date(r.get("fecha_alta")),
            "cantidad_instalada": to_num(r.get("cantidad_instalada")),
            "tiempo_entrega_dias": to_num(r.get("tiempo_entrega_dias")),
            "costo_unitario_cop": to_num(r.get("costo_unitario_cop")),
            "id_proveedor": _str(r.get("id_proveedor"))}


def cast_parametros(r):
    return {**r,
            "id_material": _str(r.get("id_material")), "clase": _str(r.get("clase")).upper(),
            "tipo_codigo": "Nuevo" if "nuevo" in _str(r.get("tipo_codigo")).lower() else "Existente",
            "cantidad_instalada": to_num(r.get("cantidad_instalada")), "consumo_3_anios": to_num(r.get("consumo_3_anios")),
            "factor_estimado": to_num(r.get("factor_estimado")), "tiempo_entrega_dias": to_num(r.get("tiempo_entrega_dias")),
            "horizonte_anios": to_num(r.get("horizonte_anios"), 1) or 1, "rata_anual": to_num(r.get("rata_anual")),
            "pp_teorico": to_num(r.get("pp_teorico")), "sm_1_anio": to_num(r.get("sm_1_anio")), "sm_2_anios": to_num(r.get("sm_2_anios")),
            "punto_pedido": to_num(r.get("punto_pedido")), "stock_maximo": to_num(r.get("stock_maximo")),
            "fecha_vigencia": parse_date(r.get("fecha_vigencia")), "stock_fisico": to_num(r.get("stock_fisico")),
            "compras_pendientes": to_num(r.get("compras_pendientes")), "posicion_inventario": to_num(r.get("posicion_inventario"))}


def cast_historico(r):
    return {"mes": parse_date(r.get("mes")), "id_material": _str(r.get("id_material")),
            "stock_inicial": to_num(r.get("stock_inicial")), "entradas": to_num(r.get("entradas")),
            "demanda": to_num(r.get("demanda")), "consumo": to_num(r.get("consumo")), "faltante": to_num(r.get("faltante")),
            "stock_final": to_num(r.get("stock_final")), "en_transito_final": to_num(r.get("en_transito_final")),
            "pp_historico": to_num(r.get("pp_historico")), "sm_historico": to_num(r.get("sm_historico"))}


def cast_compra(r):
    id_plan = r.get("id_plan")
    return {"id_oc": _str(r.get("id_oc")), "id_material": _str(r.get("id_material")), "id_proveedor": _str(r.get("id_proveedor")),
            "origen_compra": _str(r.get("origen_compra")),
            "id_plan": None if id_plan is None or _str(id_plan) in ("", "None") else _str(id_plan),
            "fecha_emision": parse_date(r.get("fecha_emision")), "fecha_prometida": parse_date(r.get("fecha_prometida")),
            "fecha_recepcion": parse_date(r.get("fecha_recepcion")),
            "cantidad_ordenada": to_num(r.get("cantidad_ordenada")), "cantidad_recibida": to_num(r.get("cantidad_recibida")),
            "precio_unitario_cop": to_num(r.get("precio_unitario_cop")),
            "lead_real_dias": None if r.get("lead_real_dias") in (None, "") else to_num(r.get("lead_real_dias")),
            "estado": _str(r.get("estado")) or "Abierta"}


def cast_plan(r):
    return {"id_plan": _str(r.get("id_plan")), "id_material": _str(r.get("id_material")), "tipo_plan": _str(r.get("tipo_plan")),
            "fecha_planificacion": parse_date(r.get("fecha_planificacion")), "fecha_programada": parse_date(r.get("fecha_programada")),
            "cantidad_planificada": to_num(r.get("cantidad_planificada")), "estado": _str(r.get("estado")),
            "fecha_ejecucion": parse_date(r.get("fecha_ejecucion")), "fecha_cancelacion": parse_date(r.get("fecha_cancelacion"))}


CASTERS = {"Catalogo": cast_catalogo, "Parametros": cast_parametros, "Historico_mensual": cast_historico, "Compras": cast_compra, "Planes": cast_plan}


def find_default_excel(data_dir):
    p = Path(data_dir)
    if not p.exists():
        return None
    files = [f for f in p.iterdir() if f.is_file() and f.suffix.lower() in (".xlsx", ".xls")]
    if not files:
        return None
    pref = next((f for f in files if re.search(r"hackathon.*bodegas.*2", f.name, re.I)), None) \
        or next((f for f in files if re.search(r"hackathon.*bodegas", f.name, re.I)), None) or files[0]
    return str(pref)


def _sheet_rows(ws):
    rows = list(ws.iter_rows(values_only=True))
    if not rows:
        return [], []
    headers = [str(h).strip() if h is not None else "" for h in rows[0]]
    out = []
    for r in rows[1:]:
        if all(v is None for v in r):
            continue
        out.append({headers[i]: r[i] for i in range(min(len(headers), len(r)))})
    return headers, out


def _process_sheet(canonical, expected, sheet_map, result):
    found = sheet_map.get(canonical)
    if not found:
        result["quality"]["warnings"].append(f"Hoja faltante: {canonical}")
        result["sheets"][canonical] = []
        return 0
    headers, raw = _sheet_rows(found)
    if not expected:
        result["sheets"][canonical] = raw
        result["quality"]["sheets_detected"].append({"sheet": canonical, "original": canonical, "rows": len(raw), "mapped": 0, "missing": 0})
        return len(raw)
    mapping, details = _map_columns(headers, expected)
    remapped = [{mapping.get(h, h): v for h, v in row.items()} for row in raw]
    caster = CASTERS.get(canonical)
    if caster:
        remapped = [caster(r) for r in remapped]
    missing = [d["field"] for d in details if d["status"] == "no_encontrado"]
    # campos esperados sin asignar
    not_mapped = [e for e in expected if e not in set(mapping.values())]
    if not_mapped:
        result["quality"]["warnings"].append(f"{canonical}: campos no detectados: {', '.join(not_mapped)}")
    result["quality"]["mapping"][canonical] = details
    result["quality"]["sheets_detected"].append({
        "sheet": canonical, "original": canonical, "rows": len(remapped),
        "mapped": sum(1 for d in details if d["status"] == "mapeado"), "missing": len(not_mapped),
    })
    result["sheets"][canonical] = remapped
    return len(remapped)


def _finalize(result):
    cat = result["sheets"].get("Catalogo") or []
    hist = result["sheets"].get("Historico_mensual") or []
    q = result["quality"]
    q["units_detected"] = sorted({c.get("unidad") for c in cat if c.get("unidad")})
    q["rows_read"] = {
        "Catalogo": len(cat), "Parametros": len(result["sheets"].get("Parametros") or []),
        "Historico_mensual": len(hist), "Compras": len(result["sheets"].get("Compras") or []),
        "Planes": len(result["sheets"].get("Planes") or []),
    }
    ids = [c.get("id_material") for c in cat]
    dup = sorted({x for x in ids if ids.count(x) > 1})
    if dup:
        q["warnings"].append(f"Catalogo: IDs duplicados: {', '.join(dup)}")
    months = sorted({h.get("mes") for h in hist if h.get("mes")})
    q["months_detected"] = len(months)
    q["month_range"] = {"from": months[0], "to": months[-1]} if months else None
    q["materials_in_history"] = len({h.get("id_material") for h in hist})
    keys = [f"{h.get('mes')}|{h.get('id_material')}" for h in hist]
    dup_hist = sorted({k for k in keys if keys.count(k) > 1})
    q["hist_duplicate_keys"] = len(dup_hist)
    if dup_hist:
        q["warnings"].append(f"Historico_mensual: {len(dup_hist)} claves mes+id_material duplicadas")
    q["hist_invalid_dates"] = sum(1 for h in hist if not h.get("mes"))
    q["compras_with_plan"] = sum(1 for c in (result["sheets"].get("Compras") or []) if c.get("id_plan"))
    known = {p.get("id_plan") for p in (result["sheets"].get("Planes") or [])}
    q["compras_plan_not_found"] = sum(1 for c in (result["sheets"].get("Compras") or []) if c.get("id_plan") and c.get("id_plan") not in known)
    if q["compras_plan_not_found"]:
        q["warnings"].append(f"Compras: {q['compras_plan_not_found']} con id_plan sin plan correspondiente")
    return result


def _open(path):
    wb = oxl_load_workbook(path, data_only=True, read_only=True)
    sheet_map = {}
    for name in wb.sheetnames:
        canonical = map_sheet_name(name)
        # normalizar la clave canónica a las de EXPECTED
        canon = {"Catalogo": "Catalogo", "Parametros": "Parametros", "Historico_mensual": "Historico_mensual",
                 "Compras": "Compras", "Planes": "Planes", "Diccionario": "Diccionario", "Guia": "Guia"}.get(canonical, canonical)
        sheet_map[canon] = wb[name]
    return sheet_map, {"sourcePath": str(path), "sheets": {}, "quality": {"sheets_detected": [], "warnings": [], "mapping": {}}}


def load_workbook(path, on_progress=None):
    sheet_map, result = _open(path)
    for canonical, expected in EXPECTED.items():
        rows = _process_sheet(canonical, expected, sheet_map, result)
        if on_progress:
            on_progress({"sheet": canonical, "rows": rows})
    return _finalize(result)


async def load_workbook_async(path, on_progress=None):
    import asyncio
    sheet_map, result = _open(path)
    for canonical, expected in EXPECTED.items():
        rows = _process_sheet(canonical, expected, sheet_map, result)
        if on_progress:
            on_progress({"sheet": canonical, "rows": rows})
        await asyncio.sleep(0)
    return _finalize(result)
