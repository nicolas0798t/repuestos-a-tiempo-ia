import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { mapSheetName, mapColumns, remapRows, validateSheet } from "./schema.js";
import { toNum, parseDate, isYes, normText } from "../utils.js";

const require = createRequire(import.meta.url);
const xlsx = require("xlsx");

const EXPECTED = {
  Catalogo: ["id_material","descripcion","numero_parte","marca","familia","unidad","clase","id_equipo","tipo_equipo","critico_operativo","critico_proceso","tipo_codigo","fecha_alta","cantidad_instalada","tiempo_entrega_dias","costo_unitario_cop","id_proveedor"],
  Parametros: ["id_material","clase","tipo_codigo","cantidad_instalada","consumo_3_anios","factor_estimado","tiempo_entrega_dias","horizonte_anios","rata_anual","pp_teorico","sm_1_anio","sm_2_anios","punto_pedido","stock_maximo","fecha_vigencia","stock_fisico","compras_pendientes","posicion_inventario"],
  Historico_mensual: ["mes","id_material","stock_inicial","entradas","demanda","consumo","faltante","stock_final","en_transito_final","pp_historico","sm_historico"],
  Compras: ["id_oc","id_material","id_proveedor","origen_compra","id_plan","fecha_emision","fecha_prometida","fecha_recepcion","cantidad_ordenada","cantidad_recibida","precio_unitario_cop","lead_real_dias","estado"],
  Planes: ["id_plan","id_material","tipo_plan","fecha_planificacion","fecha_programada","cantidad_planificada","estado","fecha_ejecucion","fecha_cancelacion"],
  Diccionario: ["Hoja","Campo","Definición"],
  Guia: []
};

function castCatalogo(r) {
  return {
    ...r,
    id_material: String(r.id_material ?? "").trim(),
    descripcion: String(r.descripcion ?? "").trim(),
    numero_parte: String(r.numero_parte ?? "").trim(),
    marca: String(r.marca ?? "").trim(),
    familia: String(r.familia ?? "").trim(),
    unidad: String(r.unidad ?? "").trim().toUpperCase(),
    clase: String(r.clase ?? "").trim().toUpperCase(),
    id_equipo: String(r.id_equipo ?? "").trim(),
    tipo_equipo: String(r.tipo_equipo ?? "").trim(),
    critico_operativo: isYes(r.critico_operativo) ? "Sí" : "No",
    critico_proceso: isYes(r.critico_proceso) ? "Sí" : "No",
    tipo_codigo: /nuevo/i.test(String(r.tipo_codigo ?? "")) ? "Nuevo" : "Existente",
    fecha_alta: parseDate(r.fecha_alta),
    cantidad_instalada: toNum(r.cantidad_instalada, 0),
    tiempo_entrega_dias: toNum(r.tiempo_entrega_dias, 0),
    costo_unitario_cop: toNum(r.costo_unitario_cop, 0),
    id_proveedor: String(r.id_proveedor ?? "").trim(),
  };
}
function castParametros(r) {
  return {
    ...r,
    id_material: String(r.id_material ?? "").trim(),
    clase: String(r.clase ?? "").trim().toUpperCase(),
    tipo_codigo: /nuevo/i.test(String(r.tipo_codigo ?? "")) ? "Nuevo" : "Existente",
    cantidad_instalada: toNum(r.cantidad_instalada, 0),
    consumo_3_anios: toNum(r.consumo_3_anios, 0),
    factor_estimado: toNum(r.factor_estimado, 0),
    tiempo_entrega_dias: toNum(r.tiempo_entrega_dias, 0),
    horizonte_anios: toNum(r.horizonte_anios, 1),
    rata_anual: toNum(r.rata_anual, 0),
    pp_teorico: toNum(r.pp_teorico, 0),
    sm_1_anio: toNum(r.sm_1_anio, 0),
    sm_2_anios: toNum(r.sm_2_anios, 0),
    punto_pedido: toNum(r.punto_pedido, 0),
    stock_maximo: toNum(r.stock_maximo, 0),
    fecha_vigencia: parseDate(r.fecha_vigencia),
    stock_fisico: toNum(r.stock_fisico, 0),
    compras_pendientes: toNum(r.compras_pendientes, 0),
    posicion_inventario: toNum(r.posicion_inventario, 0),
  };
}
function castHistorico(r) {
  return {
    mes: parseDate(r.mes),
    id_material: String(r.id_material ?? "").trim(),
    stock_inicial: toNum(r.stock_inicial, 0),
    entradas: toNum(r.entradas, 0),
    demanda: toNum(r.demanda, 0),
    consumo: toNum(r.consumo, 0),
    faltante: toNum(r.faltante, 0),
    stock_final: toNum(r.stock_final, 0),
    en_transito_final: toNum(r.en_transito_final, 0),
    pp_historico: toNum(r.pp_historico, 0),
    sm_historico: toNum(r.sm_historico, 0),
  };
}
function castCompra(r) {
  return {
    id_oc: String(r.id_oc ?? "").trim(),
    id_material: String(r.id_material ?? "").trim(),
    id_proveedor: String(r.id_proveedor ?? "").trim(),
    origen_compra: String(r.origen_compra ?? "").trim(),
    id_plan: r.id_plan == null || String(r.id_plan).trim() === "" || String(r.id_plan).trim().toLowerCase() === "none" ? null : String(r.id_plan).trim(),
    fecha_emision: parseDate(r.fecha_emision),
    fecha_prometida: parseDate(r.fecha_prometida),
    fecha_recepcion: parseDate(r.fecha_recepcion),
    cantidad_ordenada: toNum(r.cantidad_ordenada, 0),
    cantidad_recibida: toNum(r.cantidad_recibida, 0),
    precio_unitario_cop: toNum(r.precio_unitario_cop, 0),
    lead_real_dias: r.lead_real_dias == null || String(r.lead_real_dias).trim() === "" ? null : toNum(r.lead_real_dias, null),
    estado: String(r.estado ?? "").trim() || "Abierta",
  };
}
function castPlan(r) {
  return {
    id_plan: String(r.id_plan ?? "").trim(),
    id_material: String(r.id_material ?? "").trim(),
    tipo_plan: String(r.tipo_plan ?? "").trim(),
    fecha_planificacion: parseDate(r.fecha_planificacion),
    fecha_programada: parseDate(r.fecha_programada),
    cantidad_planificada: toNum(r.cantidad_planificada, 0),
    estado: String(r.estado ?? "").trim(),
    fecha_ejecucion: parseDate(r.fecha_ejecucion),
    fecha_cancelacion: parseDate(r.fecha_cancelacion),
  };
}

const CASTERS = { Catalogo: castCatalogo, Parametros: castParametros, Historico_mensual: castHistorico, Compras: castCompra, Planes: castPlan };

export function findDefaultExcel(dataDir) {
  if (!fs.existsSync(dataDir)) return null;
  const files = fs.readdirSync(dataDir).filter((f) => /\.xlsx?$/i.test(f));
  const preferred = files.find((f) => /hackathon.*bodegas.*2/i.test(f)) || files.find((f) => /hackathon.*bodegas/i.test(f)) || files[0];
  return preferred ? path.join(dataDir, preferred) : null;
}

function openWorkbook(sourcePath) {
  const wb = xlsx.readFile(sourcePath, { cellDates: false });
  const sheetMap = {};
  for (const name of wb.SheetNames) {
    const canonical = mapSheetName(name) || name;
    sheetMap[canonical] = { originalName: name, sheet: wb.Sheets[name] };
  }
  return { wb, sheetMap, result: { sourcePath, sheets: {}, quality: { sheets_detected: [], warnings: [], mapping: {} } } };
}

function processOneSheet(canonical, expected, sheetMap, result) {
  const found = sheetMap[canonical];
  if (!found) { result.quality.warnings.push(`Hoja faltante: ${canonical}`); result.sheets[canonical] = []; return 0; }
  const raw = xlsx.utils.sheet_to_json(found.sheet, { defval: null, raw: true });
  const headers = raw.length ? Object.keys(raw[0]) : [];
  if (expected.length === 0) {
    result.sheets[canonical] = raw;
    result.quality.sheets_detected.push({ sheet: canonical, original: found.originalName, rows: raw.length, mapped: 0, missing: 0 });
    return raw.length;
  }
  const { mapping, details } = mapColumns(headers, expected);
  const remapped = remapRows(raw, mapping).map((r) => (CASTERS[canonical] ? CASTERS[canonical](r) : r));
  const validation = validateSheet(canonical, remapped, expected.filter((k) => mapping[k]));
  const missing = details.filter((d) => d.status === "no_encontrado").map((d) => d.field);
  if (missing.length) result.quality.warnings.push(`${canonical}: campos no detectados: ${missing.join(", ")}`);
  result.quality.mapping[canonical] = details;
  result.quality.sheets_detected.push({
    sheet: canonical, original: found.originalName, rows: remapped.length,
    mapped: details.filter((d) => d.status === "mapeado").length,
    missing: missing.length,
    nulls: validation.nulls,
  });
  result.sheets[canonical] = remapped;
  return remapped.length;
}

function finalizeQuality(result) {

  // basic integrity checks
  const cat = result.sheets.Catalogo || [];
  const hist = result.sheets.Historico_mensual || [];
  const units = [...new Set(cat.map((c) => c.unidad).filter(Boolean))];
  result.quality.units_detected = units;
  result.quality.rows_read = {
    Catalogo: cat.length, Parametros: (result.sheets.Parametros||[]).length,
    Historico_mensual: hist.length, Compras: (result.sheets.Compras||[]).length, Planes: (result.sheets.Planes||[]).length,
  };
  // duplicate material check
  const ids = cat.map((c) => c.id_material);
  const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (dup.length) result.quality.warnings.push(`Catalogo: IDs duplicados: ${[...new Set(dup)].join(", ")}`);
  // month coverage
  const months = [...new Set(hist.map((h) => h.mes).filter(Boolean))].sort();
  result.quality.months_detected = months.length;
  result.quality.month_range = months.length ? { from: months[0], to: months[months.length - 1] } : null;
  result.quality.materials_in_history = new Set(hist.map((h) => h.id_material)).size;

  // Validaciones de claves: mes+id_material único en el histórico (regla del ejercicio)
  const histKeys = hist.map((h) => `${h.mes}|${h.id_material}`);
  const dupHist = histKeys.filter((k, i) => histKeys.indexOf(k) !== i);
  result.quality.hist_duplicate_keys = [...new Set(dupHist)].length;
  if (dupHist.length) result.quality.warnings.push(`Historico_mensual: ${new Set(dupHist).size} claves mes+id_material duplicadas`);
  result.quality.hist_invalid_dates = hist.filter((h) => !h.mes).length;
  result.quality.compras_with_plan = (result.sheets.Compras || []).filter((c) => c.id_plan).length;
  const knownPlans = new Set((result.sheets.Planes || []).map((p) => p.id_plan));
  const orphanPlans = (result.sheets.Compras || []).filter((c) => c.id_plan && !knownPlans.has(c.id_plan)).length;
  result.quality.compras_plan_not_found = orphanPlans;
  if (orphanPlans) result.quality.warnings.push(`Compras: ${orphanPlans} con id_plan sin plan correspondiente`);

  return result;
}

export function loadWorkbook(sourcePath, onProgress = null) {
  const { sheetMap, result } = openWorkbook(sourcePath);
  for (const [canonical, expected] of Object.entries(EXPECTED)) {
    const rows = processOneSheet(canonical, expected, sheetMap, result);
    if (onProgress) onProgress({ sheet: canonical, rows });
  }
  return finalizeQuality(result);
}

const tick = () => new Promise((r) => setImmediate(r));

export async function loadWorkbookAsync(sourcePath, onProgress = null) {
  const { sheetMap, result } = openWorkbook(sourcePath);
  for (const [canonical, expected] of Object.entries(EXPECTED)) {
    const rows = processOneSheet(canonical, expected, sheetMap, result);
    if (onProgress) onProgress({ sheet: canonical, rows });
    await tick();
  }
  return finalizeQuality(result);
}
