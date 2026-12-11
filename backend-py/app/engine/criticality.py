import math

from app.engine.formulas import utilidad_base_por_clase

DEFAULT_WEIGHTS = {"w_utilidad": 0.35, "w_demora": 0.25, "w_precio": 0.20, "w_riesgo": 0.20}
_KEYS = ["w_utilidad", "w_demora", "w_precio", "w_riesgo"]


def normalize_weights(w=None):
    w = w or {}
    total = sum(max(0.0, float(w.get(k, DEFAULT_WEIGHTS[k]) or 0)) for k in _KEYS)
    if not (total and total > 0):
        return dict(DEFAULT_WEIGHTS)
    out = {k: max(0.0, float(w.get(k, DEFAULT_WEIGHTS[k]) or 0)) / total for k in _KEYS}
    acc = 0.0
    for k in _KEYS[:3]:
        out[k] = round(out[k], 4)
        acc += out[k]
    out[_KEYS[3]] = round(1 - acc, 4)
    return out


def _mm(value, lo, hi):
    if hi == lo:
        return 0.0
    return max(0.0, min(100.0, (float(value or 0) - lo) / (hi - lo) * 100))


def _log_mm(value, values):
    logs = [math.log10(max(1.0, float(v or 0))) for v in values]
    return _mm(math.log10(max(1.0, float(value or 0))), min(logs), max(logs))


def compute_criticality(materials, weights_input=None):
    weights = normalize_weights(weights_input or DEFAULT_WEIGHTS)
    if not materials:
        return {"materials": [], "weights": weights}
    dem = [float(m.get("demora_efectiva_dias") or 0) for m in materials]
    pre = [float(m.get("costo_unitario_cop") or 0) for m in materials]
    fre = [float(m.get("demanda_freq_60m") or 0) for m in materials]
    ins = [float(m.get("cantidad_instalada") or 0) for m in materials]
    fal = [float(m.get("faltantes_60m") or 0) for m in materials]
    defi = [float(m.get("deficit_cobertura") or 0) for m in materials]
    qui = [float(m.get("prob_quiebre_pct") or 0) for m in materials]

    enriched = []
    for m in materials:
        base = utilidad_base_por_clase(m.get("clase"), m.get("critico_operativo"), m.get("critico_proceso"))
        u = base * 0.65 + _mm(m.get("demanda_freq_60m"), min(fre), max(fre)) * 0.20 + _mm(m.get("cantidad_instalada"), min(ins), max(ins)) * 0.15
        d_ = _mm(m.get("demora_efectiva_dias"), min(dem), max(dem))
        p_ = _log_mm(m.get("costo_unitario_cop"), pre)
        s_ = _mm(m.get("faltantes_60m"), min(fal), max(fal)) * 0.35 + _mm(m.get("deficit_cobertura"), min(defi), max(defi)) * 0.35 + _mm(m.get("prob_quiebre_pct"), min(qui), max(qui)) * 0.30
        score = max(0.0, min(100.0, weights["w_utilidad"] * u + weights["w_demora"] * d_ + weights["w_precio"] * p_ + weights["w_riesgo"] * s_))
        nivel = "1 - CRÍTICO EXTREMO" if score >= 60 else "2 - ALTA CRITICIDAD" if score >= 48 else "3 - CRITICIDAD MEDIA" if score >= 36 else "4 - BAJA CRITICIDAD"
        enriched.append({**m, "u_utilidad": round(u, 2), "d_demora": round(d_, 2), "p_precio": round(p_, 2), "s_riesgo": round(s_, 2),
                         "utilidad_operativa": round(u, 2), "score_criticidad": round(score, 2), "nivel_criticidad": nivel})

    def rank_map(key):
        ordered = sorted(enriched, key=lambda x: (-float(x.get(key) or 0), str(x.get("id_material") or "")))
        return {m["id_material"]: i + 1 for i, m in enumerate(ordered)}

    rg, ru, rd, rp = rank_map("score_criticidad"), rank_map("u_utilidad"), rank_map("d_demora"), rank_map("p_precio")
    final = [{**m, "rank_general": rg[m["id_material"]], "rank_utilidad": ru[m["id_material"]],
              "rank_demora": rd[m["id_material"]], "rank_precio": rp[m["id_material"]]} for m in enriched]
    final.sort(key=lambda x: x["rank_general"])
    return {"materials": final, "weights": weights}
