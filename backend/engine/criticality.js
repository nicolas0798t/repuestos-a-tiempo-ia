import { round, clamp, safeDiv, sum } from "../utils.js";
import { utilidadBasePorClase, isABC, isDE } from "./formulas.js";

export const DEFAULT_WEIGHTS = {
  w_utilidad: 0.35,
  w_demora: 0.25,
  w_precio: 0.20,
  w_riesgo: 0.20,
};

export function normalizeWeights(w) {
  const keys = ["w_utilidad", "w_demora", "w_precio", "w_riesgo"];
  const out = {};
  let total = 0;
  for (const k of keys) total += Math.max(0, Number(w?.[k] ?? DEFAULT_WEIGHTS[k]));
  if (total <= 0) return { ...DEFAULT_WEIGHTS };
  for (const k of keys) out[k] = Math.max(0, Number(w?.[k] ?? DEFAULT_WEIGHTS[k])) / total;
  // round but keep sum 1
  let acc = 0;
  keys.forEach((k, i) => { if (i < 3) { out[k] = round(out[k], 4); acc += out[k]; } else { out[k] = round(1 - acc, 4); } });
  return out;
}

function minMaxNorm(value, min, max) {
  if (max === min) return 0;
  return clamp(((value - min) / (max - min)) * 100, 0, 100);
}
function logMinMaxNorm(value, values) {
  const logs = values.map((v) => Math.log10(Math.max(1, Number(v) || 0)));
  const lv = Math.log10(Math.max(1, Number(value) || 0));
  return minMaxNorm(lv, Math.min(...logs), Math.max(...logs));
}

export function computeCriticality(materials, weightsInput = DEFAULT_WEIGHTS) {
  const weights = normalizeWeights(weightsInput);
  if (!materials.length) return { materials: [], weights, stats: {} };

  // Precompute ranges
  const demoraVals = materials.map((m) => Number(m.demora_efectiva_dias) || 0);
  const precioVals = materials.map((m) => Number(m.costo_unitario_cop) || 0);
  const demandaFreqVals = materials.map((m) => Number(m.demanda_freq_60m) || 0); // months with demanda>0
  const instaladaVals = materials.map((m) => Number(m.cantidad_instalada) || 0);
  const faltantesVals = materials.map((m) => Number(m.faltantes_60m) || 0);
  const deficitVals = materials.map((m) => Number(m.deficit_cobertura) || 0);
  const quiebreVals = materials.map((m) => Number(m.prob_quiebre_pct) || 0);

  const enriched = materials.map((m) => {
    // U_i: utilidad operativa
    const baseClase = utilidadBasePorClase(m.clase, m.critico_operativo, m.critico_proceso);
    const freqNorm = minMaxNorm(m.demanda_freq_60m || 0, Math.min(...demandaFreqVals), Math.max(...demandaFreqVals));
    const instNorm = minMaxNorm(m.cantidad_instalada || 0, Math.min(...instaladaVals), Math.max(...instaladaVals));
    // Combine: 65% class/criticality, 20% frequency, 15% installed base
    const U = clamp(baseClase * 0.65 + freqNorm * 0.20 + instNorm * 0.15, 0, 100);

    // D_i: demora efectiva
    const D = minMaxNorm(m.demora_efectiva_dias || 0, Math.min(...demoraVals), Math.max(...demoraVals));

    // P_i: precio log-normalized
    const P = logMinMaxNorm(m.costo_unitario_cop || 0, precioVals);

    // S_i: riesgo de stock (faltantes, deficit, prob quiebre)
    const faltNorm = minMaxNorm(m.faltantes_60m || 0, Math.min(...faltantesVals), Math.max(...faltantesVals));
    const defNorm = minMaxNorm(m.deficit_cobertura || 0, Math.min(...deficitVals), Math.max(...deficitVals));
    const qNorm = minMaxNorm(m.prob_quiebre_pct || 0, Math.min(...quiebreVals), Math.max(...quiebreVals));
    const S = clamp(faltNorm * 0.35 + defNorm * 0.35 + qNorm * 0.30, 0, 100);

    const score = clamp(weights.w_utilidad * U + weights.w_demora * D + weights.w_precio * P + weights.w_riesgo * S, 0, 100);

    let nivel = "4 - BAJA CRITICIDAD";
    if (score >= 60) nivel = "1 - CRÍTICO EXTREMO";
    else if (score >= 48) nivel = "2 - ALTA CRITICIDAD";
    else if (score >= 36) nivel = "3 - CRITICIDAD MEDIA";

    return {
      ...m,
      u_utilidad: round(U, 2),
      d_demora: round(D, 2),
      p_precio: round(P, 2),
      s_riesgo: round(S, 2),
      score_criticidad: round(score, 2),
      nivel_criticidad: nivel,
    };
  });

  // Ranks (1 = highest)
  const rankBy = (arr, key) => {
    const sorted = [...arr].sort((a,b)=> (b[key] - a[key]) || String(a.id_material).localeCompare(String(b.id_material)));
    const map = new Map();
    sorted.forEach((m, i) => map.set(m.id_material, i + 1));
    return map;
  };
  const rGeneral = rankBy(enriched, "score_criticidad");
  const rU = rankBy(enriched, "u_utilidad");
  const rD = rankBy(enriched, "d_demora");
  const rP = rankBy(enriched, "p_precio");

  const final = enriched.map((m) => ({
    ...m,
    rank_general: rGeneral.get(m.id_material),
    rank_utilidad: rU.get(m.id_material),
    rank_demora: rD.get(m.id_material),
    rank_precio: rP.get(m.id_material),
  })).sort((a,b)=>a.rank_general - b.rank_general);

  return { materials: final, weights };
}
