import { round, safeDiv, clamp } from "../utils.js";

export const HORIZON_DEFAULT = 1;
export const DAYS_YEAR = 360;

export function isABC(clase) { return ["A", "B", "C"].includes(String(clase).toUpperCase()); }
export function isDE(clase) { return ["D", "E"].includes(String(clase).toUpperCase()); }

export function clasePriority(clase) {
  const c = String(clase).toUpperCase();
  if (c === "B") return 4; // highest
  if (c === "A") return 3;
  if (c === "C") return 2;
  if (c === "E") return 1;
  if (c === "D") return 0;
  return -1;
}

export function utilidadBasePorClase(clase, criticoOperativo, criticoProceso) {
  // B > A > E > D > C  (per spec)
  const c = String(clase).toUpperCase();
  let base = 20;
  if (c === "B") base = 100;
  else if (c === "A") base = 85;
  else if (c === "E") base = 55;
  else if (c === "D") base = 40;
  else if (c === "C") base = 20;
  // reinforce with explicit critical flags
  if (criticoProceso === "Sí" || criticoProceso === true) base = Math.max(base, 95);
  if (criticoOperativo === "Sí" || criticoOperativo === true) base = Math.max(base, 80);
  return base;
}

export function calcRCA({ clase, tipo_codigo, consumo_3_anios, cantidad_instalada }) {
  const c = String(clase).toUpperCase();
  const tipo = String(tipo_codigo);
  const inst = Number(cantidad_instalada) || 0;
  const c3 = Number(consumo_3_anios) || 0;
  const isNuevo = tipo.toLowerCase() === "nuevo";
  if (isNuevo && ["A", "B", "C"].includes(c)) return inst * 0.10;
  if (!isNuevo && ["A", "B"].includes(c)) return Math.max(c3 / 3, inst * 0.20);
  if (!isNuevo && c === "C") return c3 > 0 ? c3 / 3 : inst * 0.20;
  // D/E: not PP/SM driven, but RCA useful as reference (use observed avg if any)
  if (c3 > 0) return c3 / 3;
  return inst * 0.10;
}

export function calcPP({ rca, tiempo_entrega_dias }) {
  const ppTeorico = (Number(tiempo_entrega_dias) * Number(rca)) / DAYS_YEAR;
  const ppOperativo = Math.max(1, Math.ceil(ppTeorico));
  return { ppTeorico: round(ppTeorico, 6), ppOperativo };
}

export function calcSM({ rca, ppOperativo, horizonte_anios = 1 }) {
  const h = Number(horizonte_anios) || 1;
  return Math.max(ppOperativo, Math.ceil(Number(rca) * h));
}

export function posicionNeta({ stock_fisico, compras_pendientes, reservado_ot }) {
  return (Number(stock_fisico) || 0) + (Number(compras_pendientes) || 0) - (Number(reservado_ot) || 0);
}

export function sugerenciaReposicion({ clase, posicion_neta, pp_operativo, sm_vigente }) {
  const c = String(clase).toUpperCase();
  if (!["A", "B", "C"].includes(c)) {
    return { dispara: false, cantidad_sugerida: 0, motivo: "Clase D/E: reposición por plan, no por PP/SM" };
  }
  const dispara = posicion_neta <= pp_operativo;
  const cantidad = dispara ? Math.max(0, Math.ceil(sm_vigente - posicion_neta)) : 0;
  return { dispara, cantidad_sugerida: cantidad, motivo: dispara ? "Posición neta <= PP" : "Posición neta > PP" };
}

export function coberturaDias({ posicion_neta, rca }) {
  const daily = (Number(rca) || 0) / DAYS_YEAR;
  if (daily <= 0) return posicion_neta > 0 ? 9999 : 0;
  return round(posicion_neta / daily, 1);
}

export function classifySeries(historyRows) {
  // historyRows: sorted by mes asc, with demanda
  const n = historyRows.length || 1;
  const demands = historyRows.map((r) => Number(r.demanda) || 0);
  const nonZero = demands.filter((d) => d > 0);
  const intervals = [];
  let lastIdx = -1;
  for (let i = 0; i < demands.length; i++) {
    if (demands[i] > 0) {
      if (lastIdx >= 0) intervals.push(i - lastIdx);
      lastIdx = i;
    }
  }
  const adi = intervals.length ? intervals.reduce((a, b) => a + b, 0) / intervals.length : (nonZero.length === 0 ? 999 : n);
  const meanNz = nonZero.length ? nonZero.reduce((a, b) => a + b, 0) / nonZero.length : 0;
  const stdNz = nonZero.length > 1 ? Math.sqrt(nonZero.reduce((s, x) => s + (x - meanNz) ** 2, 0) / nonZero.length) : 0;
  const cv2 = meanNz > 0 ? (stdNz / meanNz) ** 2 : 0;
  let tipo = "suave";
  if (adi > 1.32 && cv2 > 0.49) tipo = "erratica_intermitente"; // lumpy
  else if (adi > 1.32) tipo = "intermitente";
  else if (cv2 > 0.49) tipo = "erratica";
  return { adi: round(adi, 4), cv2: round(cv2, 4), tipo, nonZeroMonths: nonZero.length, nMonths: historyRows.length };
}

