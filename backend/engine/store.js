import path from "node:path";
import { dbAll, dbGet, dbRun, getDataDir, resetRuntimeData, seedPurchaseOrdersFromExcel, logAudit } from "../db/sqlite.js";
import { round, round2, sum, toNum, normalizeId, daysBetween, uid } from "../utils.js";
import { loadWorkbook, loadWorkbookAsync, findDefaultExcel } from "../ingest/loader.js";
import { isABC, calcRCA, calcPP, calcSM, posicionNeta, coberturaDias, classifySeries, sugerenciaReposicion } from "./formulas.js";
import { selectForecast, bootstrapLeadTimeDemand, probQuiebre } from "./forecast.js";
import { backtestMaterial, aggregateBacktest } from "./backtest.js";
import { correlationMatrix } from "./correlation.js";
import { computeCriticality, normalizeWeights, DEFAULT_WEIGHTS } from "./criticality.js";
import { buildOptimizationItems, knapsack01 } from "./optimizer.js";

const DEFAULT_PARAMS = { budgetMcop: 319 };

let state = {
  loaded: false,
  sourceName: null,
  sourcePath: null,
  loadedAt: null,
  warnings: [],
  quality: null,
  sheets: null, // {Catalogo, Parametros, Historico_mensual, Compras, Planes, Guia, Diccionario}
  base: [], // materiales pre-criticidad (forecast/backtest cacheados por carga)
  lastComputed: null,
};

function src() { return state.sheets || { Catalogo: [], Parametros: [], Historico_mensual: [], Compras: [], Planes: [], Guia: [], Diccionario: [] }; }

export function getStatus() {
  const s = src();
  return {
    loaded: state.loaded,
    sourceName: state.sourceName,
    source: state.sourcePath ? path.basename(state.sourcePath) : state.sourceName,
    loadedAt: state.loadedAt,
    warnings: state.warnings,
    quality: state.quality,
    counts: state.loaded ? {
      Catalogo: s.Catalogo.length, Parametros: s.Parametros.length, Historico_mensual: s.Historico_mensual.length,
      Compras: s.Compras.length, Planes: s.Planes.length, Guia: s.Guia.length, Diccionario: s.Diccionario.length,
    } : null,
    params: { ...DEFAULT_PARAMS },
  };
}

function groupById(rows, key = "id_material") {
  const m = new Map();
  for (const r of rows || []) {
    const id = normalizeId(r[key]);
    if (!m.has(id)) m.set(id, []);
    m.get(id).push(r);
  }
  return m;
}

function avgDelayAndOtif(purchases) {
  const received = (purchases || []).filter((p) => String(p.estado).toLowerCase() === "recibida" && p.fecha_prometida && p.fecha_recepcion);
  let onTime = 0, delaySum = 0;
  for (const p of received) {
    const d = daysBetween(p.fecha_prometida, p.fecha_recepcion);
    if (d == null) continue;
    if (d <= 0) onTime++;
    delaySum += Math.max(0, d);
  }
  return {
    otif_pct: received.length ? round2((onTime / received.length) * 100) : 0,
    retraso_promedio_dias: received.length ? round2(delaySum / received.length) : 0,
    recibidas: received.length,
  };
}

// ------------------------------------------------------------------ carga
export function loadFromPath(filePath, onProgress = null) {
  const wb = loadWorkbook(filePath, onProgress ? ({ sheet, rows }) => onProgress({ stage: "lectura", detail: `Hoja ${sheet}: ${rows} filas leídas y mapeadas` }) : null);
  const sheets = wb.sheets;
  if (!sheets.Catalogo?.length) throw new Error("El Excel no contiene materiales en Catalogo");
  state.sheets = sheets;
  state.loaded = true;
  state.sourcePath = filePath;
  state.sourceName = path.basename(filePath);
  state.loadedAt = new Date().toISOString();
  state.warnings = wb.quality?.warnings || [];
  state.quality = wb.quality || null;
  state.lastComputed = null;
  buildBase(onProgress ? ({ procesados, total }) => onProgress({ stage: "base", detail: `Base: ${procesados}/${total} materiales (RCA, pronóstico, bootstrap, backtest)` }) : null);
  try { seedPurchaseOrdersFromExcel(sheets.Compras || []); } catch (e) { console.warn("[store] seed OCs:", e.message); }
  try { validarInventario(); } catch (e) { console.warn("[store] validacion inicial:", e.message); }
  return getStatus();
}

// Versión asíncrona para jobs de carga con progreso observable.
// Atómica: si falla antes del commit, el dataset anterior queda intacto.
export async function loadFromPathAsync(filePath, onProgress = null) {
  const emit = (stage, detail) => { try { onProgress && onProgress({ stage, detail }); } catch {} };
  emit("lectura", "Leyendo el workbook y mapeando hojas/columnas…");
  const wb = await loadWorkbookAsync(filePath, ({ sheet, rows }) => emit("lectura", `Hoja ${sheet}: ${rows} filas leídas y mapeadas`));
  const sheets = wb.sheets;
  if (!sheets.Catalogo?.length) throw new Error("El Excel no contiene materiales en Catalogo");
  emit("base", "Construyendo base: agregados 60m, RCA, pronóstico SBA/TSB, bootstrap y backtest…");
  const built = await buildBaseAsync(sheets, ({ procesados, total }) => emit("base", `Base: ${procesados}/${total} materiales procesados (forecast + bootstrap + backtest)`));
  // Commit atómico
  state.sheets = sheets;
  state.loaded = true;
  state.sourcePath = filePath;
  state.sourceName = path.basename(filePath);
  state.loadedAt = new Date().toISOString();
  state.warnings = wb.quality?.warnings || [];
  state.quality = wb.quality || null;
  state.base = built;
  state.lastComputed = null;
  emit("seed", "Sembrando órdenes de compra del Excel en SQLite…");
  try { seedPurchaseOrdersFromExcel(sheets.Compras || []); } catch (e) { console.warn("[store] seed OCs:", e.message); }
  emit("validacion", "Validación inicial: snapshots y alertas de inventario…");
  try { validarInventario(); } catch (e) { console.warn("[store] validacion inicial:", e.message); }
  emit("validacion", "Validación inicial completada");
  return getStatus();
}

export function tryLoadDefault() {
  const found = findDefaultExcel(getDataDir());
  if (!found) return { loaded: false, error: "No se encontro Excel en ./data" };
  const st = loadFromPath(found);
  return { loaded: true, ...st };
}

export function resetDemo() {
  resetRuntimeData();
  state.sheets = null; state.loaded = false; state.base = []; state.lastComputed = null;
  const r = tryLoadDefault();
  return { ok: true, ...r };
}

// ---------------------------------------------------------- base (cache)
function buildLookupsCtx(s) {
  const paramById = new Map((s.Parametros || []).map((p) => [normalizeId(p.id_material), p]));
  const histById = groupById(s.Historico_mensual);
  for (const arr of histById.values()) arr.sort((a, b) => String(a.mes).localeCompare(String(b.mes)));
  const comprasById = groupById(s.Compras);
  const planesById = groupById(s.Planes);
  return { paramById, histById, comprasById, planesById };
}

function computeBaseMaterial(cat, ctx) {
  const { paramById, histById, comprasById, planesById } = ctx;
    const id = normalizeId(cat.id_material);
    const par = paramById.get(id) || {};
    const hist = histById.get(id) || [];
    const compras = comprasById.get(id) || [];
    const planes = planesById.get(id) || [];
    const pendingPlans = planes.filter((p) => String(p.estado).toLowerCase() === "pendiente");

    const comprasPendientesBase = compras
      .filter((c) => String(c.estado).toLowerCase() !== "recibida" && String(c.estado).toLowerCase() !== "cancelada")
      .reduce((acc, c) => acc + Math.max(0, toNum(c.cantidad_ordenada) - toNum(c.cantidad_recibida)), 0);

    const demoraCatalogo = toNum(par.tiempo_entrega_dias ?? cat.tiempo_entrega_dias);
    const delay = avgDelayAndOtif(compras);
    const demoraEfectiva = demoraCatalogo + delay.retraso_promedio_dias;

    const consumo3 = par.consumo_3_anios ?? 0;
    const instalada = par.cantidad_instalada ?? cat.cantidad_instalada ?? 0;
    const tipoCodigo = par.tipo_codigo || cat.tipo_codigo;
    const rca = calcRCA({ clase: cat.clase, tipo_codigo: tipoCodigo, consumo_3_anios: consumo3, cantidad_instalada: instalada });

    const sumF = (k) => hist.reduce((a, r) => a + (toNum(r[k]) || 0), 0);
    const series = classifySeries(hist);
    const sel = selectForecast(hist, series);
    const forecastMonthly = toNum(sel.chosen?.forecastPerMonth);

    const stockBase = toNum(par.stock_fisico);
    let boot = { p50: 0, p80: 0, p90: 0, p95: 0, ropIA: 0, mean: 0 };
    let probQuiebre = 0;
    if (isABC(cat.clase)) {
      boot = bootstrapLeadTimeDemand(hist, Math.max(1, demoraEfectiva), 1500);
      probQuiebre = probQuiebreAt(boot.samples, stockBase + comprasPendientesBase);
    }

    const bt = backtestMaterial(hist);

    return {
      ...cat,
      id_material: id,
      clase: String(cat.clase || "").trim().toUpperCase(),
      clase_catalogo: String(cat.clase || "").trim().toUpperCase(),
      costo_unitario_cop: toNum(cat.costo_unitario_cop),
      cantidad_instalada: toNum(instalada),
      consumo_3_anios: toNum(consumo3),
      tipo_codigo: tipoCodigo,
      horizonte_anios: toNum(par.horizonte_anios, 1) || 1,
      stock_base: stockBase,
      compras_pendientes_base: round2(comprasPendientesBase),
      rca: round2(rca),
      demanda_60m: round2(sumF("demanda")),
      consumo_60m: round2(sumF("consumo")),
      faltantes_60m: round2(sumF("faltante")),
      entradas_60m: round2(sumF("entradas")),
      demanda_freq_60m: hist.filter((r) => toNum(r.demanda) > 0).length,
      demora_catalogo_dias: round2(demoraCatalogo),
      tiempo_entrega_dias: round2(demoraCatalogo),
      retraso_proveedor_dias: round2(delay.retraso_promedio_dias),
      demora_efectiva_dias: round2(demoraEfectiva),
      unidades_compradas_60m: round2(compras.reduce((a, c) => a + toNum(c.cantidad_ordenada), 0)),
      serie_adi: series.adi, serie_cv2: series.cv2, serie_tipo: series.tipo,
      forecast_method: sel.chosen?.method || "SBA",
      forecast_reason: sel.reason || "",
      forecast_monthly: round2(forecastMonthly),
      demanda_pronosticada_12m: round2(forecastMonthly * 12),
      rop_ia: isABC(cat.clase) ? Math.ceil(toNum(boot.ropIA)) : 0,
      rop_p50: round2(boot.p50 || 0), rop_p70: round2(boot.p80 || 0), rop_p90: round2(boot.p90 || 0), rop_p95: round2(boot.p95 || 0),
      prob_quiebre_pct: round2(probQuiebre * 100),
      tsb_obsolescencia: !!sel.tsb?.obsolescencia,
      planes_pendientes: pendingPlans.length,
      backtest: bt,
    };
}

function buildBase(onProgress = null) {
  const ctx = buildLookupsCtx(src());
  const catalogo = src().Catalogo || [];
  const built = catalogo.map((cat, i) => {
    const m = computeBaseMaterial(cat, ctx);
    if (onProgress && (i + 1) % 25 === 0) onProgress({ procesados: i + 1, total: catalogo.length });
    return m;
  });
  state.base = built;
  return built;
}

const tick = () => new Promise((r) => setImmediate(r));

async function buildBaseAsync(sheets, onProgress = null) {
  const ctx = buildLookupsCtx(sheets);
  const catalogo = sheets.Catalogo || [];
  const built = [];
  for (let i = 0; i < catalogo.length; i++) {
    built.push(computeBaseMaterial(catalogo[i], ctx));
    if (onProgress && (i + 1) % 10 === 0) onProgress({ procesados: i + 1, total: catalogo.length });
    if ((i + 1) % 10 === 0) await tick();
  }
  return built;
}

function probQuiebreAt(samples, posicion) {
  const p = probQuiebre(samples || [], posicion);
  return p;
}

// ------------------------------------------------------------------ live
export function getLiveInventoryMap() {
  const map = new Map();
  for (const m of state.base) {
    map.set(m.id_material, {
      id_material: m.id_material,
      stock_base: m.stock_base,
      stock_fisico: m.stock_base,
      reservado_ot: 0,
      compras_pendientes_base: m.compras_pendientes_base,
      recibido: 0,
      despachado: 0,
    });
  }
  if (!state.loaded) return map;

  const events = [];
  for (const r of dbAll("SELECT * FROM receipts")) events.push({ fecha: String(r.fecha_recepcion || ""), tipo: "receipt", id_material: r.id_material, qty: toNum(r.cantidad) });
  for (const r of dbAll("SELECT * FROM reservations WHERE estado IN ('despachado','cerrado')")) {
    events.push({ fecha: String(r.fecha_despacho || r.fecha_reserva || ""), tipo: "consumo", id_material: r.id_material, qty: toNum(r.cantidad_consumida) });
  }
  for (const c of dbAll("SELECT * FROM cycle_counts")) events.push({ fecha: String(c.fecha || ""), tipo: "conteo", id_material: c.id_material, qty: toNum(c.stock_fisico_contado) });
  events.sort((a, b) => a.fecha.localeCompare(b.fecha));

  for (const e of events) {
    const it = map.get(e.id_material);
    if (!it) continue;
    if (e.tipo === "receipt") { it.stock_fisico += e.qty; it.recibido += e.qty; }
    else if (e.tipo === "consumo") { it.stock_fisico -= e.qty; it.despachado += e.qty; }
    else if (e.tipo === "conteo") { it.stock_fisico = e.qty; }
  }
  for (const r of dbAll("SELECT * FROM reservations WHERE estado='reservado'")) {
    const it = map.get(r.id_material);
    if (it) it.reservado_ot += toNum(r.cantidad);
  }
  // Pendientes live: suma DB de OCs Abiertas (Excel sembradas + runtime). Al recibir,
  // la OC sale de Abierta o baja su saldo, así la posición no se duplica.
  // Fallback a la base del Excel si la tabla aún no tiene filas sembradas.
  const dbPend = new Map();
  let dbPendRows = 0;
  for (const o of dbAll("SELECT id_material, SUM(cantidad_ordenada-cantidad_recibida) AS pend FROM purchase_orders WHERE estado='Abierta' GROUP BY id_material")) {
    dbPend.set(o.id_material, toNum(o.pend)); dbPendRows++;
  }
  for (const it of map.values()) {
    it.stock_fisico = round2(it.stock_fisico);
    it.compras_pendientes = round2(dbPendRows > 0 ? (dbPend.get(it.id_material) || 0) : it.compras_pendientes_base);
    it.stock_libre = round2(it.stock_fisico - it.reservado_ot);
    it.posicion_neta = round2(posicionNeta({ stock_fisico: it.stock_fisico, compras_pendientes: it.compras_pendientes, reservado_ot: it.reservado_ot }));
  }
  return map;
}

// ------------------------------------------------------------------ computed
export function getComputed(weightsInput, horizonYears, budgetMcopInput) {
  const weights = normalizeWeights(weightsInput || DEFAULT_WEIGHTS);
  const budgetMcop = budgetMcopInput != null && Number.isFinite(Number(budgetMcopInput)) ? Number(budgetMcopInput) : DEFAULT_PARAMS.budgetMcop;
  const horizonOverride = horizonYears != null && Number.isFinite(Number(horizonYears)) ? Number(horizonYears) : null;

  if (!state.loaded) {
    return {
      materials: [], recommendations: [], weights, horizonYears: horizonOverride, budgetMcop,
      correlation: { variables: [], matrix: [], top: [], pairsCount: 0 },
      optimizer: { selected: [], totalCost: 0, totalValue: 0, budget: budgetMcop * 1000000 },
      backtest: { materials: 0, mae_referencia: null, mae_ia: null, mejora_pct: null },
      kpis: null, computedAt: new Date().toISOString(),
    };
  }

  const live = getLiveInventoryMap();
  const planesById = groupById(src().Planes);
  const pendingQty = (id) => (planesById.get(id) || []).filter((p) => String(p.estado).toLowerCase() === "pendiente").reduce((a, p) => a + toNum(p.cantidad_planificada), 0);

  let mats = state.base.map((m) => {
    const lv = live.get(m.id_material) || { stock_fisico: m.stock_base, reservado_ot: 0, compras_pendientes: m.compras_pendientes_base, stock_libre: m.stock_base, recibido: 0, despachado: 0 };
    const horizonte = horizonOverride ?? m.horizonte_anios ?? 1;
    let pp = 0, sm = 0;
    if (isABC(m.clase)) {
      pp = calcPP({ rca: m.rca, tiempo_entrega_dias: m.demora_catalogo_dias }).ppOperativo;
      sm = calcSM({ rca: m.rca, ppOperativo: pp, horizonte_anios: horizonte });
    }
    const posNet = lv.posicion_neta ?? posicionNeta({ stock_fisico: lv.stock_fisico, compras_pendientes: lv.compras_pendientes, reservado_ot: lv.reservado_ot });
    return {
      ...m,
      horizonte_vigente: horizonte,
      stock_fisico: lv.stock_fisico,
      reservado_ot: lv.reservado_ot,
      stock_libre: lv.stock_libre,
      compras_pendientes: lv.compras_pendientes,
      // Posición según regla del ejercicio: stock físico + OC abiertas (sin descontar reservas OT)
      posicion_inventario: round2(lv.stock_fisico + lv.compras_pendientes),
      posicion_neta: posNet,
      pp_operativo: pp,
      sm_vigente: sm,
      deficit_cobertura: round2(isABC(m.clase) ? Math.max(0, pp - posNet) : Math.max(0, pendingQty(m.id_material) - (lv.stock_libre ?? lv.stock_fisico))),
      cantidad_planificada_pendiente: round2(pendingQty(m.id_material)),
      cobertura_dias: round2(coberturaDias({ posicion_neta: posNet, rca: m.rca })),
      requiere_validacion_tecnica: (m.clase === "A" || m.clase === "B") && toNum(m.demanda_60m) === 0,
      valor_inventario: round2(lv.stock_fisico * m.costo_unitario_cop),
    };
  });

  const crit = computeCriticality(mats, weights);
  mats = crit.materials.map((m) => ({
    ...m,
    utilidad_operativa: m.u_utilidad,
    // posicion_inventario conserva la definición del ejercicio (físico + abiertas)
  }));
  // computeCriticality ordena por rank desc; restauramos orden por id_material para salidas estables
  mats.sort((a, b) => a.id_material.localeCompare(b.id_material));

  const correlation = correlationMatrix(mats);

  const comprasByPlan = new Map();
  for (const c of src().Compras || []) {
    if (!c.id_plan) continue;
    if (!comprasByPlan.has(c.id_plan)) comprasByPlan.set(c.id_plan, []);
    comprasByPlan.get(c.id_plan).push(c);
  }
  const earliestPending = (id) => {
    const pend = (planesById.get(id) || []).filter((p) => String(p.estado).toLowerCase() === "pendiente").sort((a, b) => String(a.fecha_programada).localeCompare(String(b.fecha_programada)));
    return pend[0] || null;
  };

  const recs = mats.map((m) => {
    let cantidad = 0, decision = "SIN ACCION", motivo = "Posicion suficiente frente a politica/RCA.";
    // Gatillo del ejercicio: posición de inventario = físico + OC abiertas (sin reservas OT)
    const posicionEjercicio = round2(m.stock_fisico + m.compras_pendientes);
    const requiereValidacion = (m.clase === "A" || m.clase === "B") && toNum(m.demanda_60m) === 0;
    if (isABC(m.clase)) {
      const sug = sugerenciaReposicion({ clase: m.clase, posicion_neta: posicionEjercicio, pp_operativo: m.pp_operativo, sm_vigente: m.sm_vigente });
      cantidad = sug.cantidad_sugerida;
      if (sug.dispara) {
        decision = posicionEjercicio <= 0 ? "COMPRA URGENTE" : "REORDENAR";
        motivo = `Posicion de inventario ${posicionEjercicio} <= PP ${m.pp_operativo}; sugerido = SM ${m.sm_vigente} - posicion.`;
      } else if (m.sm_vigente > 0 && m.stock_fisico > m.sm_vigente) {
        decision = "SOBRESTOCK"; motivo = "Stock fisico por encima del stock maximo (SM).";
      }
    } else {
      const plan0 = earliestPending(m.id_material);
      cantidad = Math.max(0, Math.ceil(m.cantidad_planificada_pendiente - m.stock_libre));
      const comprasPlan = plan0 ? (comprasByPlan.get(plan0.id_plan) || []) : [];
      const detallePlan = plan0 ? `Plan ${plan0.id_plan} (${String(plan0.fecha_programada).slice(0, 10)}): requiere ${toNum(plan0.cantidad_planificada)} ${m.unidad}; pendiente total ${round2(m.cantidad_planificada_pendiente)}; disponible neto ${round2(m.stock_libre)}. ${comprasPlan.length ? `Compra(s) asociada(s): ${comprasPlan.map((c) => c.id_oc).join(", ")}.` : "Sin compra asociada al proximo plan."}` : "Sin plan pendiente.";
      if (cantidad > 0) { decision = "COMPRAR SEGUN PLAN"; motivo = `Material D/E sin PP/SM permanente. ${detallePlan} Deficit neto ${cantidad}: revisar plan y fecha antes de comprar.`; }
      else { decision = "PLANIFICADO"; motivo = `Material D/E gestionado por plan; sin deficit neto actual. ${detallePlan}`; }
    }
    if (requiereValidacion) motivo += " Clase A/B sin demanda observada en 60 meses: NO eliminar ni degradar automaticamente; requiere validacion tecnica humana.";
    if (m.tsb_obsolescencia && cantidad > 0) motivo += " Senal TSB de posible obsolescencia: validar antes de comprar.";
    return {
      id_material: m.id_material, descripcion: m.descripcion, clase: m.clase, unidad: m.unidad,
      familia: m.familia, id_equipo: m.id_equipo, tipo_equipo: m.tipo_equipo,
      id_proveedor: m.id_proveedor, costo_unitario_cop: m.costo_unitario_cop,
      demora_efectiva_dias: m.demora_efectiva_dias, demora_catalogo_dias: m.demora_catalogo_dias,
      stock_fisico: m.stock_fisico, stock_libre: m.stock_libre, compras_pendientes: m.compras_pendientes,
      posicion_inventario: posicionEjercicio, posicion_neta: m.posicion_neta,
      pp_operativo: m.pp_operativo, sm_vigente: m.sm_vigente,
      demanda_pronosticada_12m: m.demanda_pronosticada_12m, demanda_60m: m.demanda_60m,
      rop_ia: m.rop_ia, prob_quiebre_pct: m.prob_quiebre_pct,
      score_criticidad: m.score_criticidad, nivel_criticidad: m.nivel_criticidad, u_utilidad: m.u_utilidad,
      requiere_validacion_tecnica: requiereValidacion,
      fecha_proximo_plan: earliestPending(m.id_material)?.fecha_programada || null,
      cantidad_sugerida: cantidad, costo_total_sugerido: round2(cantidad * m.costo_unitario_cop),
      decision, decision_label: decision, motivo_accion: motivo, metodo_forecast: m.forecast_method,
    };
  });

  // Orden de prioridad: A/B/C por score (desempate de clase B>A>C); D/E por fecha del próximo plan
  const clasePrio = (c) => ({ B: 4, A: 3, C: 2, E: 1, D: 0 }[String(c).toUpperCase()] ?? -1);
  recs.sort((a, b) => {
    const aDE = !isABC(a.clase), bDE = !isABC(b.clase);
    if (aDE !== bDE) return aDE ? 1 : -1;
    if (aDE && bDE) return String(a.fecha_proximo_plan || "9999").localeCompare(String(b.fecha_proximo_plan || "9999")) || a.id_material.localeCompare(b.id_material);
    return (toNum(b.score_criticidad) - toNum(a.score_criticidad)) || (clasePrio(b.clase) - clasePrio(a.clase)) || a.id_material.localeCompare(b.id_material);
  });

  const optimizer = knapsack01(buildOptimizationItems(recs, { onlySuggested: true }), budgetMcop * 1000000);
  const selIds = new Set((optimizer.selected || []).map((x) => x.id_material));
  for (const r of recs) r.seleccionada_optimizacion = selIds.has(r.id_material);

  const backtestAgg = aggregateBacktest(mats.map((m) => ({ backtest: m.backtest })));
  const kpis = computeKpis(mats, recs, backtestAgg);

  const comp = {
    materials: mats, recommendations: recs, weights, horizonYears: horizonOverride, budgetMcop,
    correlation, optimizer, backtest: backtestAgg, kpis, computedAt: new Date().toISOString(),
  };
  state.lastComputed = comp;
  return comp;
}

function computeKpis(mats, recs, btAgg) {
  const compras = src().Compras || [];
  const delay = avgDelayAndOtif(compras);
  const active = mats.filter((m) => isABC(m.clase));
  const totalValue = sum(mats.map((m) => toNum(m.valor_inventario)));
  return {
    valor_inventario_mcop: round2(totalValue / 1000000),
    valor_inventario_cop: round2(totalValue),
    total_materiales: mats.length,
    skus_criticos: mats.filter((m) => String(m.nivel_criticidad).startsWith("1") || String(m.nivel_criticidad).startsWith("2")).length,
    skus_criticos_extremos: mats.filter((m) => String(m.nivel_criticidad).startsWith("1")).length,
    skus_bajo_pp: active.filter((m) => m.posicion_neta < m.pp_operativo).length,
    skus_stockout_risk: active.filter((m) => m.posicion_neta <= 0).length,
    skus_sobre_stock: active.filter((m) => m.sm_vigente > 0 && m.stock_fisico > m.sm_vigente).length,
    capital_inmovilizado_mcop: round2(sum(active.map((m) => (m.sm_vigente > 0 && m.stock_fisico > m.sm_vigente ? (m.stock_fisico - m.sm_vigente) * m.costo_unitario_cop : 0))) / 1000000),
    otif_pct: delay.otif_pct,
    retraso_promedio_dias: delay.retraso_promedio_dias,
    ordenes_sugeridas: recs.filter((r) => r.cantidad_sugerida > 0).length,
    backtest_global_mae: btAgg?.mae_ia ?? null,
    backtest_global_mape: null,
    mejora_vs_referencia_pct: btAgg?.mejora_pct ?? null,
  };
}

export function getKpis() { return state.lastComputed?.kpis || getComputed().kpis; }
export function getMaterials() { return getComputed().materials; }
export function getMaterial(id) { return getMaterials().find((m) => m.id_material === normalizeId(id)) || null; }
export function getRecommendations() { return getComputed().recommendations; }
export function getCorrelation() { return getComputed().correlation; }
export function getBacktest() { return getComputed().backtest; }

export function getMaterialDetail(id) {
  const m = getMaterial(id);
  if (!m) return null;
  const idn = normalizeId(id);
  const s = src();
  const hist = (s.Historico_mensual || []).filter((r) => normalizeId(r.id_material) === idn).sort((a, b) => String(a.mes).localeCompare(String(b.mes)));
  const compras = (s.Compras || []).filter((r) => normalizeId(r.id_material) === idn);
  const planes = getPlansView().filter((r) => normalizeId(r.id_material) === idn);
  let audit = [];
  try { audit = dbAll("SELECT * FROM audit_log WHERE entidad_id=? OR detalle LIKE ? ORDER BY id DESC LIMIT 30", [idn, `%${idn}%`]); } catch {}
  const rec = getComputed().recommendations.find((r) => r.id_material === idn) || null;
  return { material: m, historico: hist, compras, planes, audit, planDecision: null, recommendation: rec, backtest: m.backtest || null };
}

export function getPlansView() {
  const s = src();
  const comp = getComputed();
  const byId = new Map(comp.materials.map((m) => [m.id_material, m]));
  const comprasByPlan = new Map();
  for (const c of s.Compras || []) {
    if (!c.id_plan) continue;
    if (!comprasByPlan.has(c.id_plan)) comprasByPlan.set(c.id_plan, []);
    comprasByPlan.get(c.id_plan).push(c);
  }
  return (s.Planes || []).map((p) => {
    const m = byId.get(normalizeId(p.id_material));
    const req = toNum(p.cantidad_planificada);
    const disponible = m ? (isABC(m.clase) ? m.stock_libre : m.stock_fisico) : 0;
    const deficit = Math.max(0, req - disponible);
    return {
      ...p,
      descripcion: m?.descripcion || p.descripcion || "",
      unidad: m?.unidad || "",
      id_equipo: m?.id_equipo || null,
      tipo_equipo: m?.tipo_equipo || null,
      clase: m?.clase || null,
      stock_fisico: m?.stock_fisico ?? null,
      stock_libre: m?.stock_libre ?? null,
      disponible_neto: round2(disponible),
      faltante_neto: round2(deficit),
      tiene_deficit: deficit > 0,
      score_criticidad: m?.score_criticidad ?? null,
      nivel_criticidad: m?.nivel_criticidad ?? null,
      compras_asociadas: (comprasByPlan.get(p.id_plan) || []).map((c) => ({ id_oc: c.id_oc, estado: c.estado, cantidad_ordenada: c.cantidad_ordenada, cantidad_recibida: c.cantidad_recibida, fecha_prometida: c.fecha_prometida })),
    };
  }).sort((a, b) => String(a.fecha_programada).localeCompare(String(b.fecha_programada)));
}

export function getOpenPOsEnriched() {
  const byId = new Map(state.base.map((m) => [m.id_material, m]));
  const rows = dbAll("SELECT * FROM purchase_orders ORDER BY CASE WHEN estado='Abierta' THEN 0 ELSE 1 END, fecha_prometida ASC, fecha_emision DESC");
  return rows.map((o) => {
    const m = byId.get(o.id_material) || {};
    return { ...o, descripcion: m.descripcion || o.id_material, unidad: m.unidad || "", clase: m.clase || "", costo_unitario_cop: toNum(o.precio_unitario_cop) || toNum(m.costo_unitario_cop) };
  });
}

export function getDashboardExtras() {
  const comp = getComputed();
  const mats = comp.materials;
  const s = src();

  let bajoMin = 0, enRango = 0, sobreMax = 0, planDE = 0;
  for (const m of mats) {
    if (!isABC(m.clase)) { planDE++; continue; }
    if (m.posicion_neta < m.pp_operativo) bajoMin++;
    else if (m.sm_vigente > 0 && m.stock_fisico > m.sm_vigente) sobreMax++;
    else enRango++;
  }
  const donut = [
    { name: "En rango", value: enRango, color: "#10B981" },
    { name: "Bajo mínimo", value: bajoMin, color: "#F59E0B" },
    { name: "Sobre máximo", value: sobreMax, color: "#3B82F6" },
    { name: "Planificado D/E", value: planDE, color: "#94A3B8" },
  ];
  const abc = mats.filter((m) => isABC(m.clase));
  const disponibilidadPct = abc.length ? round2((abc.filter((m) => m.posicion_neta >= m.pp_operativo).length / abc.length) * 100) : 0;

  const hist = s.Historico_mensual || [];
  const lastMonth = hist.length ? hist.reduce((mx, r) => (String(r.mes) > mx ? String(r.mes) : mx), "") : null;
  const lastRows = hist.filter((r) => r.mes === lastMonth);
  const entradas30 = round2(lastRows.reduce((a, r) => a + toNum(r.entradas), 0));
  const salidas30 = round2(lastRows.reduce((a, r) => a + toNum(r.consumo), 0));
  const totalDem = sum(hist.map((r) => toNum(r.demanda)));
  const totalFalt = sum(hist.map((r) => toNum(r.faltante)));
  const nivelServicioPct = totalDem > 0 ? round2(Math.max(0, Math.min(100, ((totalDem - totalFalt) / totalDem) * 100))) : 100;

  const inmovil = mats.filter((m) => (m.clase === "A" || m.clase === "B") && toNum(m.demanda_60m) === 0 && toNum(m.stock_fisico) > 0);
  const capitalInmovilizadoMcop = round2(sum(inmovil.map((m) => m.stock_fisico * m.costo_unitario_cop)) / 1000000);

  const byMes = new Map();
  for (const r of hist) {
    const mes = String(r.mes || "").slice(0, 7);
    if (!mes) continue;
    if (!byMes.has(mes)) byMes.set(mes, { mes, entradas: 0, salidas: 0 });
    const g = byMes.get(mes);
    g.entradas += toNum(r.entradas); g.salidas += toNum(r.consumo);
  }
  const monthlyFlow = [...byMes.values()].sort((a, b) => a.mes.localeCompare(b.mes)).slice(-6).map((g) => ({ ...g, entradas: round2(g.entradas), salidas: round2(g.salidas) }));

  // alerts (desde datos reales, sin hardcode por material)
  // Primero las alertas persistentes generadas por movimientos de inventario;
  // luego las calculadas al vuelo (OC atrasada), sin duplicar materiales ya alertados.
  const persistedAll = getInventoryAlerts("activa");
  const alertsActivasTotal = persistedAll.length;
  const persistedAlerts = persistedAll.slice(0, 12).map((r) => ({
    id: `persist-${r.id}`, alert_id: r.id, persistente: true,
    material: r.id_material, titulo: r.titulo, detalle: r.detalle,
    delta: r.valor_nuevo || "", tipo: r.severidad === "critico" ? "critico" : (r.severidad === "medio" ? "medio" : "alto"),
  }));
  const alerts = [...persistedAlerts];
  const yaAlertados = new Set(persistedAlerts.map((a) => a.material));
  const lowPP = abc.filter((m) => m.posicion_neta < m.pp_operativo && !yaAlertados.has(m.id_material)).sort((a, b) => (a.posicion_neta - a.pp_operativo) - (b.posicion_neta - b.pp_operativo)).slice(0, 3);
  for (const m of lowPP) {
    alerts.push({
      id: `a-${m.id_material}`, material: m.id_material,
      titulo: `${m.descripcion} bajo punto de pedido`,
      detalle: `Posicion neta ${round2(m.posicion_neta)} < PP ${m.pp_operativo} (clase ${m.clase}).`,
      delta: `${round2(m.posicion_neta - m.pp_operativo)} u`,
      tipo: m.posicion_neta <= 0 ? "critico" : "alto",
    });
  }
  const latePOs = dbAll("SELECT * FROM purchase_orders WHERE estado='Abierta' AND fecha_prometida IS NOT NULL AND fecha_prometida < date('now') ORDER BY fecha_prometida ASC LIMIT 3");
  if (latePOs.length) {
    const po = latePOs[0];
    const mm = mats.find((x) => x.id_material === po.id_material);
    alerts.push({ id: "a-po", material: po.id_material, titulo: `OC ${po.id_oc} atrasada (${mm?.descripcion || po.id_material})`, detalle: `Prometida ${String(po.fecha_prometida).slice(0, 10)}. ${latePOs.length} OC(s) abiertas atrasadas.`, delta: `+${latePOs.length} OC`, tipo: "alto" });
  }

  const movements = [];
  for (const r of dbAll("SELECT r.*, po.id_proveedor FROM receipts r LEFT JOIN purchase_orders po ON po.id_oc=r.id_oc ORDER BY r.fecha_recepcion DESC LIMIT 12")) {
    movements.push({ fecha: r.fecha_recepcion, material: r.id_material, tipo: "Entrada", cantidad: toNum(r.cantidad), ubicacion: "Recepcion", responsable: r.usuario || "Bodega", ref: r.id_oc });
  }
  for (const r of dbAll("SELECT * FROM reservations ORDER BY fecha_reserva DESC LIMIT 12")) {
    movements.push({ fecha: String(r.fecha_despacho || r.fecha_reserva || "").slice(0, 16), material: r.id_material, tipo: r.estado === "reservado" ? "Reserva" : "Salida", cantidad: r.estado === "reservado" ? toNum(r.cantidad) : -toNum(r.cantidad_consumida), ubicacion: r.ot, responsable: r.solicitante || "Mantenimiento", ref: r.id });
  }
  for (const c of dbAll("SELECT * FROM cycle_counts ORDER BY fecha DESC LIMIT 12")) {
    movements.push({ fecha: String(c.fecha || "").slice(0, 16), material: c.id_material, tipo: "Ajuste", cantidad: toNum(c.diferencia), ubicacion: "Conteo ciclico", responsable: c.usuario || "Bodega", ref: c.id });
  }
  if (movements.length < 8 && lastRows.length) {
    const top = lastRows.filter((r) => toNum(r.entradas) > 0 || toNum(r.consumo) > 0).slice(0, 8 - movements.length);
    for (const h of top) {
      movements.push({ fecha: lastMonth, material: h.id_material, tipo: toNum(h.entradas) > 0 ? "Entrada" : "Consumo", cantidad: toNum(h.entradas) > 0 ? toNum(h.entradas) : -Math.abs(toNum(h.consumo)), ubicacion: "Historico mensual", responsable: "Sistema", ref: lastMonth });
    }
  }
  movements.sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));

  const planes = getPlansView();
  const planesDeficitCount = planes.filter((p) => p.tiene_deficit && String(p.estado).toLowerCase() === "pendiente").length;

  return {
    donut,
    statusDistribution: donut,
    donutTotal: mats.length,
    totalStock: round2(sum(mats.map((m) => toNum(m.stock_fisico)))),
    entradas30, salidas30, lastMonth,
    disponibilidadPct,
    nivelServicioPct,
    equiposCount: new Set(mats.map((m) => m.id_equipo).filter(Boolean)).size,
    inmovilCount: inmovil.length,
    inmovilizadoCount: inmovil.length,
    capitalInmovilizadoMcop,
    sugABC: comp.recommendations.filter((r) => isABC(r.clase) && r.cantidad_sugerida > 0).length,
    alertsActivasTotal,
    planesDeficitCount,
    alerts,
    movements: movements.slice(0, 12),
    monthlyFlow,
    ubicaciones: [
      { zona: "Zona A", nombre: "Criticos A/B", total: mats.filter((m) => m.clase === "A" || m.clase === "B").length, color: "#EF4444" },
      { zona: "Zona B", nombre: "Rotacion C", total: mats.filter((m) => m.clase === "C").length, color: "#3B82F6" },
      { zona: "Zona C", nombre: "Plan / Parada D-E", total: mats.filter((m) => m.clase === "D" || m.clase === "E").length, color: "#8B5CF6" },
    ],
  };
}

/* ------------------------------------------------------------------ */
/* Validación de inventario tras cada movimiento que afecta cantidades */
/* Compara contra el snapshot anterior: genera alertas al cruzar       */
/* umbrales (PP, stock libre/físico, nivel de criticidad, Top-10 cola) */
/* y las resuelve automáticamente al volver a rango.                   */
/* ------------------------------------------------------------------ */
function nivelNum(nivel) { const n = parseInt(String(nivel || "").trim(), 10); return Number.isFinite(n) ? n : 4; }

export function validarInventario(materialIds = null, accion = null) {
  if (!state.loaded) return { validados: 0, alertas_generadas: [], resueltas: [] };
  const comp = getComputed();
  const rankById = new Map(comp.recommendations.map((r, i) => [r.id_material, i + 1]));
  const recById = new Map(comp.recommendations.map((r) => [r.id_material, r]));
  const byId = new Map(comp.materials.map((m) => [m.id_material, m]));
  const targets = materialIds && materialIds.length ? materialIds.map((x) => byId.get(normalizeId(x))).filter(Boolean) : comp.materials;

  const generadas = [], resueltas = [];
  const activaExiste = (id, tipo) => !!dbGet("SELECT 1 AS x FROM inventory_alerts WHERE id_material=? AND tipo=? AND estado='activa'", [id, tipo]);
  const crear = (m, tipo, titulo, detalle, severidad, valorNuevo) => {
    if (activaExiste(m.id_material, tipo)) return;
    const id = uid("AL");
    dbRun("INSERT INTO inventory_alerts (id,id_material,tipo,titulo,detalle,severidad,estado,valor_nuevo,accion) VALUES (?,?,?,?,?,?, 'activa', ?,?)",
      [id, m.id_material, tipo, titulo, detalle, severidad, valorNuevo, accion || null]);
    generadas.push({ id, id_material: m.id_material, tipo, titulo, severidad });
    const rolesNotif = tipo === "BAJO_PP" || tipo === "SOBRE_MAXIMO" ? ["planificador", "bodega"]
      : tipo === "SIN_STOCK_FISICO" || tipo === "SIN_STOCK_LIBRE" ? ["bodega", "mantenimiento"]
      : ["planificador"];
    try { notificarEvento(rolesNotif, `ALERTA_${tipo}`, titulo, detalle, m.id_material, "inventory_alerts", id); } catch {}
  };
  const resolver = (id, tipo) => {
    const rows = dbAll("SELECT id FROM inventory_alerts WHERE id_material=? AND tipo=? AND estado='activa'", [id, tipo]);
    for (const r of rows) {
      dbRun("UPDATE inventory_alerts SET estado='resuelta', resuelta_en=datetime('now'), resuelta_por='sistema' WHERE id=?", [r.id]);
      resueltas.push(r.id);
    }
  };

  for (const m of targets) {
    const prev = dbGet("SELECT * FROM inventory_snapshots WHERE id_material=?", [m.id_material]);
    const cur = {
      stock_fisico: m.stock_fisico, stock_libre: m.stock_libre,
      posicion_inventario: m.posicion_inventario, posicion_neta: m.posicion_neta,
      pp_operativo: m.pp_operativo, sm_vigente: m.sm_vigente,
      score_criticidad: m.score_criticidad, nivel_criticidad: m.nivel_criticidad,
      rank: rankById.get(m.id_material) || null,
    };
    const rec = recById.get(m.id_material);
    const fmt = (x) => (x == null ? "-" : String(round2(toNum(x))));

    if (isABC(m.clase) && cur.pp_operativo > 0) {
      const bajo = cur.posicion_neta <= cur.pp_operativo;
      const bajoAntes = prev ? toNum(prev.posicion_neta) <= toNum(prev.pp_operativo) : false;
      if (bajo && !bajoAntes) crear(m, "BAJO_PP", `${m.descripcion} bajo punto de pedido`, `Posición neta ${fmt(cur.posicion_neta)} <= PP ${fmt(cur.pp_operativo)} (físico ${fmt(cur.stock_fisico)} + abiertas ${fmt(m.compras_pendientes)} − reservado ${fmt(m.reservado_ot)}; posición ejercicio ${fmt(cur.posicion_inventario)}). Cantidad sugerida: ${fmt(rec?.cantidad_sugerida || 0)} ${m.unidad || ""}.`, cur.posicion_neta <= 0 ? "critico" : "alto", `${fmt(cur.posicion_neta)} u`);
      if (!bajo && (bajoAntes || activaExiste(m.id_material, "BAJO_PP"))) resolver(m.id_material, "BAJO_PP");
      const sobre = cur.sm_vigente > 0 && cur.stock_fisico > cur.sm_vigente;
      const sobreAntes = prev ? (toNum(prev.sm_vigente) > 0 && toNum(prev.stock_fisico) > toNum(prev.sm_vigente)) : false;
      if (sobre && !sobreAntes) crear(m, "SOBRE_MAXIMO", `${m.descripcion} sobre el stock máximo`, `Stock físico ${fmt(cur.stock_fisico)} > SM ${fmt(cur.sm_vigente)} (exceso ${fmt(cur.stock_fisico - cur.sm_vigente)} ${m.unidad || ""}).`, "medio", `${fmt(cur.stock_fisico)} u`);
      if (!sobre && activaExiste(m.id_material, "SOBRE_MAXIMO")) resolver(m.id_material, "SOBRE_MAXIMO");
    }

    // SIN_STOCK_LIBRE solo si hay físico pero todo está reservado (si físico=0 manda SIN_STOCK_FISICO)
    const sinLibre = cur.stock_libre <= 0 && cur.stock_fisico > 0;
    const sinLibreAntes = prev ? (toNum(prev.stock_libre) <= 0 && toNum(prev.stock_fisico) > 0) : false;
    if (sinLibre && !sinLibreAntes) crear(m, "SIN_STOCK_LIBRE", `${m.descripcion} sin stock libre`, `Stock libre ${fmt(cur.stock_libre)} (físico ${fmt(cur.stock_fisico)} − reservado ${fmt(m.reservado_ot)}). No se pueden crear nuevas reservas sobre este material.`, "alto", `${fmt(cur.stock_libre)} u`);
    if (!sinLibre && activaExiste(m.id_material, "SIN_STOCK_LIBRE")) resolver(m.id_material, "SIN_STOCK_LIBRE");

    const sinFisico = cur.stock_fisico <= 0;
    const sinFisicoAntes = prev ? toNum(prev.stock_fisico) <= 0 : false;
    if (sinFisico && !sinFisicoAntes) crear(m, "SIN_STOCK_FISICO", `${m.descripcion} sin stock físico`, `Stock físico ${fmt(cur.stock_fisico)} ${m.unidad || ""}. Posición (con abiertas) ${fmt(cur.posicion_inventario)}.`, "critico", `${fmt(cur.stock_fisico)} u`);
    if (!sinFisico && activaExiste(m.id_material, "SIN_STOCK_FISICO")) resolver(m.id_material, "SIN_STOCK_FISICO");

    if (prev) {
      if (nivelNum(cur.nivel_criticidad) < nivelNum(prev.nivel_criticidad)) {
        crear(m, "CRITICIDAD_ESCALA", `${m.descripcion} subió de criticidad`, `Nivel ${prev.nivel_criticidad} → ${cur.nivel_criticidad} (score ${fmt(prev.score_criticidad)} → ${fmt(cur.score_criticidad)}). Revisar prioridad en la cola del Planificador.`, nivelNum(cur.nivel_criticidad) <= 2 ? "critico" : "alto", cur.nivel_criticidad);
      }
      if (cur.rank != null && cur.rank <= 10 && (prev.rank == null || toNum(prev.rank) > 10)) {
        crear(m, "TOP_PRIORIDAD", `${m.descripcion} entró al Top 10 de prioridad`, `Posición ${prev.rank ?? "-"} → ${cur.rank} en la cola de prioridad (score ${fmt(cur.score_criticidad)}, clase ${m.clase}). Cantidad sugerida: ${fmt(rec?.cantidad_sugerida || 0)} ${m.unidad || ""}.`, "alto", `#${cur.rank}`);
      }
    }

    dbRun(`INSERT INTO inventory_snapshots (id_material,stock_fisico,stock_libre,posicion_inventario,posicion_neta,pp_operativo,sm_vigente,score_criticidad,nivel_criticidad,rank,updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,datetime('now'))
           ON CONFLICT(id_material) DO UPDATE SET stock_fisico=excluded.stock_fisico, stock_libre=excluded.stock_libre, posicion_inventario=excluded.posicion_inventario, posicion_neta=excluded.posicion_neta, pp_operativo=excluded.pp_operativo, sm_vigente=excluded.sm_vigente, score_criticidad=excluded.score_criticidad, nivel_criticidad=excluded.nivel_criticidad, rank=excluded.rank, updated_at=excluded.updated_at`,
      [m.id_material, cur.stock_fisico, cur.stock_libre, cur.posicion_inventario, cur.posicion_neta, cur.pp_operativo, cur.sm_vigente, cur.score_criticidad, cur.nivel_criticidad, cur.rank]);
  }

  if (generadas.length || resueltas.length) {
    try { logAudit({ usuario: "sistema", rol: "Sistema", accion: "VALIDAR_INVENTARIO", entidad: "inventory_alerts", entidad_id: accion || "revalidacion", detalle: { generadas: generadas.length, resueltas: resueltas.length, validados: targets.length } }); } catch {}
  }
  return { validados: targets.length, alertas_generadas: generadas, resueltas };
}

export function validarMaterial(idMaterial, accion = null) {
  return validarInventario([idMaterial], accion);
}

export function getInventoryAlerts(estado = null) {
  const rows = estado
    ? dbAll("SELECT * FROM inventory_alerts WHERE estado=? ORDER BY creada_en DESC, id DESC", [estado])
    : dbAll("SELECT * FROM inventory_alerts ORDER BY creada_en DESC, id DESC");
  const byId = new Map(state.base.map((m) => [m.id_material, m]));
  return rows.map((r) => ({ ...r, descripcion: byId.get(r.id_material)?.descripcion || r.id_material, unidad: byId.get(r.id_material)?.unidad || "" }));
}

export function resolveInventoryAlert(id, usuario = "bodega") {
  const row = dbGet("SELECT * FROM inventory_alerts WHERE id=?", [id]);
  if (!row) return null;
  if (row.estado !== "activa") return row;
  dbRun("UPDATE inventory_alerts SET estado='resuelta', resuelta_en=datetime('now'), resuelta_por=? WHERE id=?", [usuario, id]);
  return dbGet("SELECT * FROM inventory_alerts WHERE id=?", [id]);
}

/* ------------------------------------------------------------------ */
/* Notificaciones entre roles, diseñadas según criticidad del material */
/* ------------------------------------------------------------------ */
export const NOTIF_ROLES = ["bodega", "mantenimiento", "planificador"];

function severidadDesdeNivel(nivel) {
  const n = nivelNum(nivel);
  return n <= 1 ? "critica" : n === 2 ? "alta" : n === 3 ? "media" : "baja";
}

export function notificarEvento(rolesDestino, tipo, titulo, mensaje, idMaterial = null, entidad = null, entidadId = null) {
  if (!state.loaded) return [];
  const comp = state.lastComputed || getComputed();
  const m = idMaterial ? comp.materials.find((x) => x.id_material === normalizeId(idMaterial)) : null;
  const nivel = m ? nivelNum(m.nivel_criticidad) : null;
  const severidad = m ? severidadDesdeNivel(nivel) : "info";
  const ids = [];
  for (const rol of [].concat(rolesDestino || [])) {
    if (!NOTIF_ROLES.includes(rol)) continue;
    const id = uid("NT");
    dbRun("INSERT INTO notifications (id,rol_destino,tipo,titulo,mensaje,id_material,clase,nivel_criticidad,score,severidad,entidad,entidad_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      [id, rol, tipo, titulo, mensaje || null, idMaterial ? normalizeId(idMaterial) : null, m?.clase || null, nivel, m ? round2(toNum(m.score_criticidad)) : null, severidad, entidad, entidadId]);
    ids.push(id);
  }
  return ids;
}

export function getNotifications(rol = null, soloNoLeidas = false, limit = 50) {
  const lim = Math.max(1, Math.min(200, Number(limit) || 50));
  let rows;
  if (rol && NOTIF_ROLES.includes(rol) && soloNoLeidas) rows = dbAll("SELECT * FROM notifications WHERE rol_destino=? AND leida=0 ORDER BY creada_en DESC, id DESC LIMIT ?", [rol, lim]);
  else if (rol && NOTIF_ROLES.includes(rol)) rows = dbAll("SELECT * FROM notifications WHERE rol_destino=? ORDER BY creada_en DESC, id DESC LIMIT ?", [rol, lim]);
  else if (soloNoLeidas) rows = dbAll("SELECT * FROM notifications WHERE leida=0 ORDER BY creada_en DESC, id DESC LIMIT ?", [lim]);
  else rows = dbAll("SELECT * FROM notifications ORDER BY creada_en DESC, id DESC LIMIT ?", [lim]);
  return rows.map((r) => ({ ...r, leida: !!r.leida }));
}

export function unreadCount(rol = null) {
  const row = (rol && NOTIF_ROLES.includes(rol))
    ? dbGet("SELECT COUNT(*) AS c FROM notifications WHERE rol_destino=? AND leida=0", [rol])
    : dbGet("SELECT COUNT(*) AS c FROM notifications WHERE leida=0");
  return toNum(row?.c);
}

export function markNotificationRead(id) {
  const row = dbGet("SELECT * FROM notifications WHERE id=?", [id]);
  if (!row) return null;
  if (!row.leida) dbRun("UPDATE notifications SET leida=1, leida_en=datetime('now') WHERE id=?", [id]);
  return { ...dbGet("SELECT * FROM notifications WHERE id=?", [id]), leida: true };
}

export function markAllNotificationsRead(rol) {
  if (rol && NOTIF_ROLES.includes(rol)) dbRun("UPDATE notifications SET leida=1, leida_en=datetime('now') WHERE rol_destino=? AND leida=0", [rol]);
  else dbRun("UPDATE notifications SET leida=1, leida_en=datetime('now') WHERE leida=0");
  return unreadCount(rol && NOTIF_ROLES.includes(rol) ? rol : null);
}

export function getAuditLog(limit = 100) {
  try { return dbAll("SELECT * FROM audit_log ORDER BY id DESC LIMIT ?", [limit]); } catch { return []; }
}
