import math


def _nice_step(step):
    if step <= 1:
        return 1
    power = 10 ** math.floor(math.log10(step))
    mult = step / power
    nice = 1 if mult <= 1 else 2 if mult <= 2 else 5 if mult <= 5 else 10
    return int(nice * power)


def knapsack01(items, budget_cop, target_cols=2500):
    """Mochila 0-1 exacta (DP) con capacidad discretizada adaptativa (paridad con Node)."""
    budget = max(0, int(float(budget_cop or 0)))
    valid = [dict(it, costo=int(float(it["costo"])), valor=float(it["valor"])) for it in items if float(it.get("costo") or 0) > 0 and float(it.get("valor") or 0) > 0]
    if budget == 0 or not valid:
        return {"selected": [], "excluded": valid, "totalCost": 0, "totalValue": 0, "budget": budget, "budgetUsedPct": 0, "step": 0, "itemsConsidered": 0, "note": "Sin presupuesto o sin ítems elegibles."}
    step = _nice_step(max(1, budget // target_cols))
    cap = budget // step
    scaled = []
    for it in valid:
        w = math.ceil(it["costo"] / step)
        if w <= cap:
            scaled.append({**it, "w": w, "costoOriginal": it["costo"]})
    n = len(scaled)
    dp = [[0.0] * (cap + 1) for _ in range(n + 1)]
    for i in range(1, n + 1):
        it = scaled[i - 1]
        prev, cur = dp[i - 1], dp[i]
        w = it["w"]
        for c in range(cap + 1):
            cur[c] = max(prev[c], prev[c - w] + it["valor"]) if c >= w else prev[c]
    selected, c = [], cap
    for i in range(n, 0, -1):
        if dp[i][c] != dp[i - 1][c]:
            selected.append(scaled[i - 1])
            c -= scaled[i - 1]["w"]
    selected.reverse()
    total_cost = sum(s["costoOriginal"] for s in selected)
    total_value = sum(s["valor"] for s in selected)
    sel_ids = {s["id_material"] for s in selected}
    return {
        "selected": [{k: v for k, v in s.items() if k not in ("w", "costoOriginal")} | {"costo": s["costoOriginal"]} for s in selected],
        "excluded": [it for it in items if it.get("id_material") not in sel_ids],
        "totalCost": total_cost, "totalValue": round(total_value, 6), "budget": budget,
        "budgetUsedPct": round(total_cost / budget * 100, 2) if budget else 0,
        "step": step, "itemsConsidered": n,
    }


def build_optimization_items(recommendations, only_suggested=True):
    out = []
    for r in recommendations or []:
        if only_suggested and not (float(r.get("cantidad_sugerida") or 0) > 0):
            continue
        if not (float(r.get("costo_unitario_cop") or 0) > 0):
            continue
        out.append({
            "id_material": r["id_material"], "descripcion": r.get("descripcion"), "clase": r.get("clase"),
            "unidad": r.get("unidad"), "cantidad_sugerida": r.get("cantidad_sugerida"),
            "costo_unitario_cop": float(r.get("costo_unitario_cop") or 0),
            "costo": float(r.get("cantidad_sugerida") or 0) * float(r.get("costo_unitario_cop") or 0),
            "score_criticidad": float(r.get("score_criticidad") or 0),
            "prob_quiebre": float(r.get("prob_quiebre_pct") or 0),
            "valor": float(r.get("score_criticidad") or 0) * (float(r.get("prob_quiebre_pct") or 0) / 100),
            "nivel_criticidad": r.get("nivel_criticidad"), "motivo": r.get("motivo_accion"),
        })
    return out
