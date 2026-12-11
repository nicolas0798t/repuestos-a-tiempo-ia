import { round, safeDiv } from "../utils.js";
import { forecastSBA, forecastTSB } from "./forecast.js";

// Backtest sin fuga: train 2021-12..2025-11 (48 meses) / test 2025-12..2026-11 (12 meses)
export const TRAIN_END = "2025-11-01"; // inclusive
export const TEST_START = "2025-12-01";
export const TEST_END = "2026-11-01";

export function splitHistory(historyRows) {
  const sorted = [...historyRows].sort((a,b) => String(a.mes).localeCompare(String(b.mes)));
  const train = sorted.filter((r) => r.mes <= TRAIN_END);
  const test = sorted.filter((r) => r.mes >= TEST_START && r.mes <= TEST_END);
  return { train, test };
}

function mae(actual, predicted) {
  const n = actual.length;
  if (!n) return null;
  let s = 0;
  for (let i = 0; i < n; i++) s += Math.abs((actual[i] || 0) - (predicted[i] || 0));
  return s / n;
}

export function backtestMaterial(historyRows) {
  const { train, test } = splitHistory(historyRows);
  if (train.length < 12 || test.length === 0) {
    return { ok: false, reason: "Datos insuficientes para backtest", trainMonths: train.length, testMonths: test.length };
  }
  const actual = test.map((r) => Number(r.demanda) || 0);

  // Reference: average of last 12 months of train
  const last12 = train.slice(-12).map((r) => Number(r.demanda) || 0);
  const refAvg = last12.reduce((a,b)=>a+b,0) / (last12.length || 1);
  const refPred = actual.map(() => refAvg);

  // IA: choose SBA or TSB based on train only (no leakage)
  const sba = forecastSBA(train);
  const tsb = forecastTSB(train);
  // pick: if obsolescence or intermittent erratic prefer TSB else SBA; also consider smooth avg
  const demandsTrain = train.map(r=>Number(r.demanda)||0);
  const nonZero = demandsTrain.filter(d=>d>0).length;
  const avgTrain = demandsTrain.reduce((a,b)=>a+b,0)/(demandsTrain.length||1);
  let iaPredValue;
  let iaMethod;
  if (tsb.obsolescencia) { iaPredValue = tsb.forecastPerMonth; iaMethod = "TSB(obsolescencia)"; }
  else {
    // compute series type roughly
    const intervals=[]; let last=-1; for(let i=0;i<demandsTrain.length;i++){ if(demandsTrain[i]>0){ if(last>=0) intervals.push(i-last); last=i; } }
    const adi = intervals.length? intervals.reduce((a,b)=>a+b,0)/intervals.length : 999;
    const meanNz = nonZero? demandsTrain.filter(d=>d>0).reduce((a,b)=>a+b,0)/nonZero : 0;
    const stdNz = nonZero>1? Math.sqrt(demandsTrain.filter(d=>d>0).reduce((s,x)=>s+(x-meanNz)**2,0)/nonZero) : 0;
    const cv2 = meanNz>0? (stdNz/meanNz)**2 : 0;
    const intermittent = adi > 1.32;
    const erratic = cv2 > 0.49;
    if (!intermittent && !erratic) { iaPredValue = avgTrain; iaMethod = "PROMEDIO_SUAVE"; }
    else if (erratic) { iaPredValue = tsb.forecastPerMonth; iaMethod = "TSB"; }
    else { iaPredValue = sba.forecastPerMonth; iaMethod = "SBA"; }
  }
  // one-step constant forecast over 12-month horizon (monthly demand rate)
  const iaPred = actual.map(() => Math.max(0, iaPredValue));

  const maeRef = mae(actual, refPred);
  const maeIA = mae(actual, iaPred);
  const mejoraPct = (maeRef != null && maeRef > 0) ? ((maeRef - maeIA) / maeRef) * 100 : (maeRef === 0 && maeIA === 0 ? 0 : null);

  // WAPE = Σ|actual−pred| / Σactual ×100. Si Σactual = 0 la métrica no aplica (null).
  const sumActual = actual.reduce((a, b) => a + (Number(b) || 0), 0);
  const absErr = (pred) => actual.reduce((s, v, i) => s + Math.abs((Number(v) || 0) - (pred[i] || 0)), 0);
  const wapeRef = sumActual > 0 ? round((absErr(refPred) / sumActual) * 100, 2) : null;
  const wapeIA = sumActual > 0 ? round((absErr(iaPred) / sumActual) * 100, 2) : null;

  return {
    ok: true,
    trainMonths: train.length,
    testMonths: test.length,
    actual,
    refAvg: round(refAvg,6),
    iaForecastPerMonth: round(iaPredValue,6),
    iaMethod,
    mae_referencia: round(maeRef,6),
    mae_ia: round(maeIA,6),
    mejora_pct: mejoraPct == null ? null : round(mejoraPct, 2),
    wape_referencia: wapeRef,
    wape_ia: wapeIA,
    suma_actual_test: round(sumActual, 6),
  };
}

export function aggregateBacktest(perMaterialResults) {
  const ok = perMaterialResults.filter((r) => r.backtest && r.backtest.ok);
  if (!ok.length) return { materials: 0, mae_referencia: null, mae_ia: null, mejora_pct: null, wape_referencia: null, wape_ia: null };
  const maeRef = ok.reduce((s,r)=>s + r.backtest.mae_referencia, 0) / ok.length;
  const maeIA = ok.reduce((s,r)=>s + r.backtest.mae_ia, 0) / ok.length;
  // WAPE agregado ponderado por volumen: Σ(MAE×n_test) / Σactual
  const sumActual = ok.reduce((s,r)=>s + (r.backtest.suma_actual_test || 0), 0);
  const errRef = ok.reduce((s,r)=>s + r.backtest.mae_referencia * (r.backtest.testMonths || 0), 0);
  const errIA = ok.reduce((s,r)=>s + r.backtest.mae_ia * (r.backtest.testMonths || 0), 0);
  return {
    materials: ok.length,
    mae_referencia: round(maeRef,6),
    mae_ia: round(maeIA,6),
    mejora_pct: maeRef > 0 ? round(((maeRef - maeIA)/maeRef)*100, 2) : 0,
    wape_referencia: sumActual > 0 ? round((errRef / sumActual) * 100, 2) : null,
    wape_ia: sumActual > 0 ? round((errIA / sumActual) * 100, 2) : null,
    mejores: ok.filter(r=>r.backtest.mejora_pct != null && r.backtest.mejora_pct > 0).length,
    peores: ok.filter(r=>r.backtest.mejora_pct != null && r.backtest.mejora_pct < 0).length,
  };
}
