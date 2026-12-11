import { round, clamp, safeDiv } from "../utils.js";
import { classifySeries, DAYS_YEAR } from "./formulas.js";

// SBA (Syntetos-Boylan Approximation) for intermittent demand
export function forecastSBA(historyRows, horizonMonths = 1) {
  const demands = historyRows.map((r) => Number(r.demanda) || 0);
  if (demands.length === 0) return { method: "SBA", forecastPerMonth: 0, p: 0, z: 0 };
  let p = 0; // estimated inter-demand interval
  let z = 0; // estimated demand size when occurs
  let lastIdx = -1;
  const intervals = [];
  const sizes = [];
  for (let i = 0; i < demands.length; i++) {
    if (demands[i] > 0) {
      sizes.push(demands[i]);
      if (lastIdx >= 0) intervals.push(i - lastIdx);
      lastIdx = i;
    }
  }
  if (sizes.length === 0) return { method: "SBA", forecastPerMonth: 0, p: 0, z: 0, intervals: 0 };
  const avgInterval = intervals.length ? intervals.reduce((a,b)=>a+b,0)/intervals.length : demands.length / sizes.length;
  p = 1 / Math.max(1, avgInterval);
  z = sizes.reduce((a,b)=>a+b,0)/sizes.length;
  // Syntetos-Boylan bias correction: (1 - (1-p)/2) * z * p approximated as (1 - (alpha?)) but standard SBA:
  // E[D] = (1 - 1/2*(1-p_est_periods?)) not quite. Standard: f = (1 - (1/T)/2?) We'll use Croston-SBA:
  // forecast = (1 - alpha/2) * z_hat / p_hat  with alpha = 0.1 default, but easier use the direct bias-corrected form:
  // SBA: f = (1 - (1-p)/2) is wrong; correct SBA: forecast = (1 - ((n-1)/(2*n)))? Simpler robust form:
  // Use Croston's method with alpha=0.1 then apply SBA correction (1 - alpha/2)
  const alpha = 0.15;
  let zHat = sizes[0];
  let pHat = intervals.length ? intervals[0] : avgInterval;
  let si = 0, ii = 0;
  for (let i = 0; i < demands.length; i++) {
    if (demands[i] > 0) {
      const interval = si === 0 ? (intervals[0] || avgInterval) : (i - lastIdxSeen(i, demands));
    }
  }
  // Proper Croston/SBA sequential
  zHat = sizes[0]; pHat = intervals.length ? intervals[0] : Math.max(1, avgInterval);
  let lastDemandIdx = demands.findIndex(d => d > 0);
  for (let i = lastDemandIdx + 1; i < demands.length; i++) {
    if (demands[i] > 0) {
      const interval = i - lastDemandIdx;
      zHat = alpha * demands[i] + (1 - alpha) * zHat;
      pHat = alpha * interval + (1 - alpha) * pHat;
      lastDemandIdx = i;
    }
  }
  const sba = (1 - alpha / 2) * (zHat / Math.max(pHat, 0.0001));
  return { method: "SBA", forecastPerMonth: Math.max(0, round(sba, 6)), zHat: round(zHat,6), pHat: round(pHat,6), alpha };
}

function lastDemandIdxBefore(index, demands) {
  for (let i = index - 1; i >= 0; i--) if (demands[i] > 0) return i;
  return -1;
}
function lastIdxSeen(i, demands){ return lastDemandIdxBefore(i, demands); }

// TSB (Teunter-Syntetos-Babai) - handles obsolescence via demand probability
export function forecastTSB(historyRows, horizonMonths = 1) {
  const demands = historyRows.map((r) => Number(r.demanda) || 0);
  if (demands.length === 0) return { method: "TSB", forecastPerMonth: 0, probDemand: 0, size: 0 };
  const alpha = 0.15;
  const beta = 0.05; // probability smoothing (slower to detect obsolescence)
  let prob = 0.1;
  let size = 0;
  let seen = false;
  for (let i = 0; i < demands.length; i++) {
    if (demands[i] > 0) {
      prob = prob + alpha * (1 - prob);
      size = seen ? size + beta * (demands[i] - size) : demands[i];
      seen = true;
    } else {
      prob = prob + alpha * (0 - prob);
      // size unchanged
    }
  }
  if (!seen) { prob = 0; size = 0; }
  const forecast = prob * size;
  const obsolescencia = prob < 0.08 && seen; // spec threshold
  return { method: "TSB", forecastPerMonth: Math.max(0, round(forecast, 6)), probDemand: round(prob, 6), size: round(size, 6), alpha, beta, obsolescencia };
}

export function selectForecast(historyRows, seriesClass) {
  const sba = forecastSBA(historyRows);
  const tsb = forecastTSB(historyRows);
  const tipo = seriesClass?.tipo || "intermitente";
  // Choose: if obsolescence detected or very intermittent/lumpy -> TSB; else SBA. For erratic also prefer TSB.
  let chosen = sba;
  let reason = "SBA por defecto para serie intermitente estable.";
  if (tsb.obsolescencia) { chosen = tsb; reason = "TSB seleccionado: probabilidad de demanda cayó bajo 0.08 (obsolescencia)."; }
  else if (tipo === "erratica_intermitente" || tipo === "lumpy") { chosen = tsb; reason = "TSB seleccionado por serie errática/intermitente (mejor ante obsolescencia)."; }
  else if (tipo === "intermitente") { chosen = sba; reason = "SBA seleccionado: serie intermitente sin señal fuerte de obsolescencia."; }
  else if (tipo === "erratica") { chosen = tsb; reason = "TSB seleccionado por variabilidad errática."; }
  else { // suave
    // use simple average but still expose SBA; pick SBA/avg-like
    const demands = historyRows.map(r=>Number(r.demanda)||0);
    const avg = demands.length ? demands.reduce((a,b)=>a+b,0)/demands.length : 0;
    chosen = { method: "PROMEDIO_SUAVE", forecastPerMonth: round(avg,6), avg, sbaRef: sba.forecastPerMonth, tsbRef: tsb.forecastPerMonth };
    reason = "Serie suave: promedio mensual (SBA/TSB como referencia).";
  }
  return { chosen, sba, tsb, reason };
}

// Willemain bootstrap (Markov 2-state + jittering) for lead-time demand
export function bootstrapLeadTimeDemand(historyRows, leadTimeDays, iterations = 1500) {
  const demands = historyRows.map((r) => Math.max(0, Number(r.demanda) || 0));
  const n = demands.length;
  const ltMonths = Math.max(1, Math.ceil((Number(leadTimeDays) || 30) / 30));
  if (n === 0) return { samples: [], ltMonths, rop: 0, probQuiebre: 0 };

  // Build 2-state Markov: state 0 = zero, state 1 = non-zero
  const states = demands.map((d) => (d > 0 ? 1 : 0));
  let t00=0,t01=0,t10=0,t11=0;
  for (let i = 1; i < states.length; i++) {
    const p = states[i-1], c = states[i];
    if (p===0 && c===0) t00++; else if (p===0 && c===1) t01++; else if (p===1 && c===0) t10++; else t11++;
  }
  const p01 = (t00+t01) === 0 ? (states.filter(s=>s===1).length / Math.max(1,n)) : t01/(t00+t01);
  const p11 = (t10+t11) === 0 ? (states.filter(s=>s===1).length / Math.max(1,n)) : t11/(t10+t11);
  const nonZeroValues = demands.filter((d) => d > 0);
  const fallbackMean = nonZeroValues.length ? nonZeroValues.reduce((a,b)=>a+b,0)/nonZeroValues.length : 0;

  // deterministic seedable PRNG (LCG) for reproducibility
  let seed = 123456789 + (demands.reduce((a,b)=>a+b,0)|0) * 97 + (leadTimeDays|0) * 31;
  const rand = () => { seed = (Math.imul(1664525, seed) + 1013904223) >>> 0; return seed / 0x100000000; };

  const samples = [];
  for (let it = 0; it < iterations; it++) {
    // start state based on last observed
    let state = states.length ? states[states.length - 1] : (nonZeroValues.length ? 1 : 0);
    let total = 0;
    for (let m = 0; m < ltMonths; m++) {
      // transition
      const r = rand();
      if (state === 0) state = r < p01 ? 1 : 0;
      else state = r < p11 ? 1 : 0;
      if (state === 1) {
        if (nonZeroValues.length > 0) {
          // sample a historical non-zero value + jittering (Willemain: z = 1 + int((X-1)*V + V/2)? simpler variant)
          const base = nonZeroValues[Math.floor(rand() * nonZeroValues.length)];
          const jitter = 1 + Math.floor(rand() * 2); // {1,2}
          let val = Math.round(base * jitter + (rand() - 0.5) * 0.2 * base);
          if (val < 1) val = 1;
          total += val;
        } else {
          total += 0;
        }
      }
    }
    samples.push(total);
  }
  samples.sort((a,b)=>a-b);
  const mean = samples.reduce((a,b)=>a+b,0)/samples.length;
  const p50 = samples[Math.floor(samples.length*0.50)];
  const p80 = samples[Math.floor(samples.length*0.80)];
  const p90 = samples[Math.floor(samples.length*0.90)];
  const p95 = samples[Math.floor(samples.length*0.95)];
  const std = Math.sqrt(samples.reduce((s,x)=>s+(x-mean)**2,0)/samples.length);
  // ROP_IA: use p95 (conservative) for critical classes; caller can choose. store p90 as default.
  const ropIA = p90;
  return { ltMonths, iterations, mean: round(mean,4), std: round(std,4), p50, p70:p80, p80, p90, p95, ropP70:p80, ropIA, samples, samplesSummary: histogram(samples) };
}

export function histogram(samples, bins = 12) {
  if (!samples.length) return [];
  const min = 0;
  const max = Math.max(...samples);
  if (max === 0) return [{ bin: "0", from: 0, to: 0, count: samples.length }];
  const width = Math.max(1, Math.ceil((max - min + 1) / bins));
  const out = [];
  for (let b = 0; b < bins; b++) {
    const from = min + b * width;
    const to = from + width - 1;
    if (from > max) break;
    const count = samples.filter((v) => v >= from && v <= to).length;
    out.push({ bin: `${from}-${to}`, from, to, count });
  }
  return out;
}

export function probQuiebre(samples, posicionNetaDisponibleAlLlegar) {
  // probability demand during LT exceeds available position
  if (!samples || !samples.length) return 0;
  const exceed = samples.filter((d) => d > posicionNetaDisponibleAlLlegar).length;
  return round(exceed / samples.length, 4);
}

export function simulateBootstrapWithPos(samples, posicionNeta) {
  const pq = probQuiebre(samples, posicionNeta);
  return { prob_quiebre: pq, prob_quiebre_pct: round(pq * 100, 2) };
}
