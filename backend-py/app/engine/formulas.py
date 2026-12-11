import math

DAYS_YEAR = 360


def is_abc(clase) -> bool:
    return str(clase or "").strip().upper() in ("A", "B", "C")


def is_de(clase) -> bool:
    return str(clase or "").strip().upper() in ("D", "E")


def clase_priority(clase) -> int:
    return {"B": 4, "A": 3, "C": 2, "E": 1, "D": 0}.get(str(clase or "").strip().upper(), -1)


def utilidad_base_por_clase(clase, critico_operativo, critico_proceso) -> float:
    c = str(clase or "").strip().upper()
    base = {"B": 100, "A": 85, "E": 55, "D": 40, "C": 20}.get(c, 20)
    if critico_proceso in ("Sí", "Si", True):
        base = max(base, 95)
    if critico_operativo in ("Sí", "Si", True):
        base = max(base, 80)
    return base


def calc_rca(clase, tipo_codigo, consumo_3_anios, cantidad_instalada) -> float:
    c = str(clase or "").strip().upper()
    inst = float(cantidad_instalada or 0)
    c3 = float(consumo_3_anios or 0)
    es_nuevo = str(tipo_codigo or "").strip().lower() == "nuevo"
    if es_nuevo and c in ("A", "B", "C"):
        return inst * 0.10
    if not es_nuevo and c in ("A", "B"):
        return max(c3 / 3, inst * 0.20)
    if not es_nuevo and c == "C":
        return c3 / 3 if c3 > 0 else inst * 0.20
    return c3 / 3 if c3 > 0 else inst * 0.10


def calc_pp(rca, tiempo_entrega_dias):
    pp_teorico = (float(tiempo_entrega_dias or 0) * float(rca or 0)) / DAYS_YEAR
    return {"pp_teorico": round(pp_teorico, 6), "pp_operativo": max(1, math.ceil(pp_teorico))}


def calc_sm(rca, pp_operativo, horizonte_anios=1) -> int:
    h = float(horizonte_anios or 1)
    return max(int(pp_operativo or 0), math.ceil(float(rca or 0) * h))


def posicion_neta(stock_fisico, compras_pendientes, reservado_ot) -> float:
    return float(stock_fisico or 0) + float(compras_pendientes or 0) - float(reservado_ot or 0)


def sugerencia_reposicion(clase, posicion, pp_operativo, sm_vigente):
    c = str(clase or "").strip().upper()
    if c not in ("A", "B", "C"):
        return {"dispara": False, "cantidad_sugerida": 0, "motivo": "Clase D/E: reposición por plan, no por PP/SM"}
    dispara = posicion <= pp_operativo
    cantidad = max(0, math.ceil(sm_vigente - posicion)) if dispara else 0
    return {"dispara": dispara, "cantidad_sugerida": cantidad, "motivo": "Posición neta <= PP" if dispara else "Posición neta > PP"}


def cobertura_dias(posicion, rca) -> float:
    daily = float(rca or 0) / DAYS_YEAR
    if daily <= 0:
        return 9999 if posicion > 0 else 0
    return round(posicion / daily, 1)


def classify_series(history_rows):
    demands = [float(r.get("demanda") or 0) for r in history_rows]
    nonzero = [d for d in demands if d > 0]
    intervals, last = [], -1
    for i, d in enumerate(demands):
        if d > 0:
            if last >= 0:
                intervals.append(i - last)
            last = i
    n = len(demands) or 1
    adi = (sum(intervals) / len(intervals)) if intervals else (999 if not nonzero else n)
    mean_nz = (sum(nonzero) / len(nonzero)) if nonzero else 0
    std_nz = (sum((x - mean_nz) ** 2 for x in nonzero) / len(nonzero)) ** 0.5 if len(nonzero) > 1 else 0
    cv2 = (std_nz / mean_nz) ** 2 if mean_nz > 0 else 0
    if adi > 1.32 and cv2 > 0.49:
        tipo = "erratica_intermitente"
    elif adi > 1.32:
        tipo = "intermitente"
    elif cv2 > 0.49:
        tipo = "erratica"
    else:
        tipo = "suave"
    return {"adi": round(adi, 4), "cv2": round(cv2, 4), "tipo": tipo, "nonZeroMonths": len(nonzero), "nMonths": len(history_rows)}
