// Benchmark interno del algoritmo: mide cada etapa por separado.
// Uso: npm run perf  (o: node --experimental-sqlite scripts/perf-benchmark.mjs)
// No modifica datos de negocio: solo recarga el Excel por defecto en memoria.
import { initDb } from "../backend/db/sqlite.js";
import { findDefaultExcel, loadWorkbook } from "../backend/ingest/loader.js";
import { correlationMatrix } from "../backend/engine/correlation.js";
import { buildOptimizationItems, knapsack01 } from "../backend/engine/optimizer.js";
import { getDataDir } from "../backend/db/sqlite.js";
import { tryLoadDefault, getComputed, getDashboardExtras, getPlansView } from "../backend/engine/store.js";

initDb();
const t = (label, fn) => { const a = performance.now(); const r = fn(); const ms = performance.now() - a; console.log(`${label}: ${ms.toFixed(1)} ms`); return { r, ms }; };
const times = (label, n, fn) => { const xs = []; let last; for (let i = 0; i < n; i++) { const a = performance.now(); last = fn(i); xs.push(performance.now() - a); } xs.sort((x, y) => x - y); const avg = xs.reduce((s, x) => s + x, 0) / xs.length; console.log(`${label} x${n}: avg ${avg.toFixed(1)} ms · p50 ${xs[Math.floor(xs.length / 2)].toFixed(1)} · min ${xs[0].toFixed(1)} · max ${xs[xs.length - 1].toFixed(1)}`); return { avg, p50: xs[Math.floor(xs.length / 2)], last }; };

const excel = findDefaultExcel(getDataDir());
console.log("Excel:", excel);

const wb = t("1. loadWorkbook (lectura + casts + validaciones)", () => loadWorkbook(excel));
console.log("   sheets:", Object.fromEntries(Object.entries(wb.r.sheets).map(([k, v]) => [k, v.length])));

const load = t("2. tryLoadDefault = loadWorkbook + buildBase (RCA/PP/SM base, SBA/TSB, bootstrap 1500xABC, backtest) + seed OCs", () => tryLoadDefault());
console.log("   loaded:", load.r.loaded, "source:", load.r.sourceName);

const c1 = t("3. getComputed() 1a vez (live map + PP/SM + criticidad + correlación + recomendaciones + mochila + KPIs)", () => getComputed());
const cN = times("4. getComputed() repetido (sin recargar Excel)", 10, () => getComputed());
const cW = times("5. getComputed() simulador (otros pesos/horizonte/presupuesto)", 5, (i) => getComputed({ w_utilidad: 0.2 + i * 0.05, w_demora: 0.3, w_precio: 0.2, w_riesgo: 0.3 }, i % 2 ? 2 : 1, 300 + i * 100));
const corr = t("6. solo correlationMatrix (12x12 Pearson, 100 materiales)", () => correlationMatrix(c1.r.materials));
const knap = t("7. solo mochila knapsack01 (presupuesto 500 M COP)", () => knapsack01(buildOptimizationItems(c1.r.recommendations, { onlySuggested: true }), 500 * 1000000));
const dash = times("8. getDashboardExtras()", 5, () => getDashboardExtras());
const plans = times("9. getPlansView()", 5, () => getPlansView());

const comp = c1.r;
console.log("\nResumen:");
console.log(JSON.stringify({
  loadWorkbook_ms: +wb.ms.toFixed(1),
  tryLoadDefault_ms: +load.ms.toFixed(1),
  getComputed_first_ms: +c1.ms.toFixed(1),
  getComputed_avg_ms: +cN.avg.toFixed(1),
  getComputed_simulator_avg_ms: +cW.avg.toFixed(1),
  correlation_only_ms: +corr.ms.toFixed(1),
  knapsack_ms: +knap.ms.toFixed(1),
  dashboard_avg_ms: +dash.avg.toFixed(1),
  plans_avg_ms: +plans.avg.toFixed(1),
  materiales: comp.materials.length,
  recomendaciones: comp.recommendations.length,
  sugeridas: comp.recommendations.filter(r => r.cantidad_sugerida > 0).length,
  knapsack_selected: comp.optimizer.selected?.length,
  payload_materials_kb: Math.round(JSON.stringify(comp.materials).length / 1024),
}, null, 1));
