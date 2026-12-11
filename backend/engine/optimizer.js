import { round } from "../utils.js";

/**
 * 0-1 Knapsack exact DP.
 * items: [{ id_material, costo, valor, ...meta }]
 * budget: number (COP)
 * Returns selected items maximizing total valor subject to sum costo <= budget.
 *
 * To keep DP table manageable, we discretize by a "step" (COP).
 * Default step = 10000 COP (10k) which gives <= 500k columns for 5B budget - too big.
 * We'll choose step adaptively based on budget/target granularity.
 */
export function knapsack01(items, budgetCOP, options = {}) {
  const budget = Math.max(0, Math.floor(Number(budgetCOP) || 0));
  const valid = items
    .filter((it) => Number(it.costo) > 0 && Number(it.valor) > 0)
    .map((it) => ({ ...it, costo: Math.floor(Number(it.costo)), valor: Number(it.valor) }));

  if (budget === 0 || valid.length === 0) {
    return { selected: [], totalCost: 0, totalValue: 0, budget, excluded: valid, step: 0, note: "Sin presupuesto o sin ítems elegibles." };
  }

  // Adaptive step: aim for ~2000-4000 columns max
  const targetCols = options.targetCols || 2500;
  let step = Math.max(1, Math.floor(budget / targetCols));
  // round step to nice number
  step = niceStep(step);
  const cap = Math.floor(budget / step);

  // Also scale costs
  const scaled = valid.map((it) => {
    const w = Math.max(1, Math.ceil(it.costo / step)); // ceil to avoid over-budget
    return { ...it, w, costoOriginal: it.costo };
  }).filter((it) => it.w <= cap);

  const n = scaled.length;
  // DP as 2D? n*cap can be 200*2500 = 500k - fine.
  // Use typed arrays per row for memory.
  const dp = Array(n + 1);
  for (let i = 0; i <= n; i++) dp[i] = new Float64Array(cap + 1);

  for (let i = 1; i <= n; i++) {
    const it = scaled[i - 1];
    const prev = dp[i - 1];
    const cur = dp[i];
    for (let w = 0; w <= cap; w++) {
      const without = prev[w];
      let withIt = -Infinity;
      if (it.w <= w) withIt = prev[w - it.w] + it.valor;
      cur[w] = withIt > without ? withIt : without;
    }
  }

  // reconstruct
  let w = cap;
  const selected = [];
  for (let i = n; i >= 1; i--) {
    if (dp[i][w] !== dp[i - 1][w]) {
      const it = scaled[i - 1];
      selected.push(it);
      w -= it.w;
    }
  }
  selected.reverse();
  const totalCost = selected.reduce((s, it) => s + it.costoOriginal, 0);
  const totalValue = selected.reduce((s, it) => s + it.valor, 0);
  const selectedIds = new Set(selected.map((s) => s.id_material));
  const excluded = items.filter((it) => !selectedIds.has(it.id_material));

  return {
    selected: selected.map(({ w: _w, costoOriginal, ...rest }) => ({ ...rest, costo: costoOriginal })),
    excluded,
    totalCost,
    totalValue: round(totalValue, 6),
    budget,
    budgetUsedPct: budget > 0 ? round((totalCost / budget) * 100, 2) : 0,
    step,
    itemsConsidered: scaled.length,
  };
}

function niceStep(step) {
  if (step <= 1) return 1;
  const pow = Math.pow(10, Math.floor(Math.log10(step)));
  const mult = step / pow;
  let niceMult;
  if (mult <= 1) niceMult = 1;
  else if (mult <= 2) niceMult = 2;
  else if (mult <= 5) niceMult = 5;
  else niceMult = 10;
  return niceMult * pow;
}

export function buildOptimizationItems(recommendations, { onlySuggested = true } = {}) {
  return (recommendations || [])
    .filter((r) => (!onlySuggested || r.cantidad_sugerida > 0) && (Number(r.costo_unitario_cop) > 0))
    .map((r) => ({
      id_material: r.id_material,
      descripcion: r.descripcion,
      clase: r.clase,
      unidad: r.unidad,
      cantidad_sugerida: r.cantidad_sugerida,
      costo_unitario_cop: Number(r.costo_unitario_cop) || 0,
      costo: (Number(r.cantidad_sugerida) || 0) * (Number(r.costo_unitario_cop) || 0),
      score_criticidad: Number(r.score_criticidad) || 0,
      prob_quiebre: Number(r.prob_quiebre_pct) || 0,
      valor: (Number(r.score_criticidad) || 0) * ((Number(r.prob_quiebre_pct) || 0) / 100),
      nivel_criticidad: r.nivel_criticidad,
      motivo: r.motivo_accion,
    }));
}
