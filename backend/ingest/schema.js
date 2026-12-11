import { normStr, normText } from "../utils.js";

const SYNONYMS = {
  id_material: ["id_material", "material", "codigo_material", "codigo", "item", "sku", "id_item", "material_id", "cod_material"],
  descripcion: ["descripcion", "descripcion_material", "desc", "nombre", "texto_breve", "detalle"],
  numero_parte: ["numero_parte", "nro_parte", "part_number", "pn", "num_parte"],
  marca: ["marca", "fabricante", "brand"],
  familia: ["familia", "categoria", "family"],
  unidad: ["unidad", "um", "unidad_medida", "uom", "medida"],
  clase: ["clase", "clase_abc", "class", "tipo_clase"],
  id_equipo: ["id_equipo", "equipo", "tag_equipo", "activo", "asset"],
  tipo_equipo: ["tipo_equipo", "equipo_tipo", "tipo_activo"],
  critico_operativo: ["critico_operativo", "critico_op", "operativo_critico", "criticidad_operativa"],
  critico_proceso: ["critico_proceso", "critico_proc", "proceso_critico", "criticidad_proceso"],
  tipo_codigo: ["tipo_codigo", "tipo", "codigo_tipo", "nuevo_existente", "estatus_codigo"],
  fecha_alta: ["fecha_alta", "alta", "fecha_creacion"],
  cantidad_instalada: ["cantidad_instalada", "instalada", "q_instalada", "cant_instalada", "poblacion_instalada"],
  tiempo_entrega_dias: ["tiempo_entrega_dias", "lead_time", "lead_time_dias", "lt", "tiempo_entrega", "dias_entrega", "demora_catalogo"],
  costo_unitario_cop: ["costo_unitario_cop", "costo_unitario", "precio", "precio_unitario", "valor_unitario", "costo", "costo_cop"],
  id_proveedor: ["id_proveedor", "proveedor", "vendor", "supplier", "id_vendor"],
  consumo_3_anios: ["consumo_3_anios", "consumo_3_anos", "consumo_36m", "consumo_3y"],
  factor_estimado: ["factor_estimado", "factor"],
  horizonte_anios: ["horizonte_anios", "horizonte", "horizonte_anos"],
  rata_anual: ["rata_anual", "demanda_anual", "consumo_anual"],
  pp_teorico: ["pp_teorico", "punto_pedido_teorico"],
  sm_1_anio: ["sm_1_anio", "sm_1_ano", "stock_max_1_anio"],
  sm_2_anios: ["sm_2_anios", "sm_2_anos", "stock_max_2_anios"],
  punto_pedido: ["punto_pedido", "pp", "rop", "reorder_point"],
  stock_maximo: ["stock_maximo", "sm", "stock_max"],
  fecha_vigencia: ["fecha_vigencia", "vigencia"],
  stock_fisico: ["stock_fisico", "stock", "existencia", "inventario_fisico", "on_hand"],
  compras_pendientes: ["compras_pendientes", "en_transito", "pendiente_compra", "ordenes_abiertas", "on_order"],
  posicion_inventario: ["posicion_inventario", "posicion_neta", "net_position"],
  mes: ["mes", "periodo", "fecha", "month", "fecha_mes"],
  stock_inicial: ["stock_inicial", "inventario_inicial"],
  entradas: ["entradas", "recepciones", "ingresos"],
  demanda: ["demanda", "demanda_total", "solicitud"],
  consumo: ["consumo", "consumo_real", "salidas"],
  faltante: ["faltante", "faltantes", "backorder", "deficit"],
  stock_final: ["stock_final", "inventario_final", "saldo_final"],
  en_transito_final: ["en_transito_final", "transito_final"],
  pp_historico: ["pp_historico", "pp_hist"],
  sm_historico: ["sm_historico", "sm_hist"],
  id_oc: ["id_oc", "oc", "orden_compra", "purchase_order", "po"],
  origen_compra: ["origen_compra", "origen"],
  id_plan: ["id_plan", "plan", "id_plan_mantenimiento"],
  fecha_emision: ["fecha_emision", "emision", "fecha_orden"],
  fecha_prometida: ["fecha_prometida", "prometida", "eta", "fecha_comprometida"],
  fecha_recepcion: ["fecha_recepcion", "recepcion", "fecha_llegada"],
  cantidad_ordenada: ["cantidad_ordenada", "qty_ordenada", "cantidad_oc", "ordenada"],
  cantidad_recibida: ["cantidad_recibida", "qty_recibida", "recibida"],
  precio_unitario_cop: ["precio_unitario_cop", "precio_unitario", "costo_unitario", "valor_unitario"],
  lead_real_dias: ["lead_real_dias", "lead_real", "dias_reales"],
  estado: ["estado", "status", "estatus"],
  tipo_plan: ["tipo_plan", "tipo_mantenimiento", "clase_plan"],
  fecha_planificacion: ["fecha_planificacion", "planificacion"],
  fecha_programada: ["fecha_programada", "programada", "fecha_plan"],
  cantidad_planificada: ["cantidad_planificada", "cantidad", "qty_plan"],
  fecha_ejecucion: ["fecha_ejecucion", "ejecucion"],
  fecha_cancelacion: ["fecha_cancelacion", "cancelacion"]
};

const SHEET_SYNONYMS = {
  Guia: ["guia", "guide", "instrucciones", "readme"],
  Catalogo: ["catalogo", "catalogue", "materiales", "items", "maestro", "master"],
  Parametros: ["parametros", "parameters", "params", "politica", "inventario"],
  Historico_mensual: ["historico_mensual", "historico", "history", "mensual", "consumos", "demanda_historica"],
  Compras: ["compras", "ordenes", "purchase", "po", "oc", "ordenes_compra"],
  Planes: ["planes", "plan", "mantenimiento", "paradas", "schedule"],
  Diccionario: ["diccionario", "dictionary", "definiciones", "glosario"]
};

function levenshtein(a, b) {
  a = String(a); b = String(b);
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  const dp = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

function similarity(a, b) {
  a = normStr(a); b = normStr(b);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b) || b.includes(a)) return 0.92;
  const dist = levenshtein(a, b);
  return 1 - dist / Math.max(a.length, b.length);
}

export function mapSheetName(name) {
  const n = normStr(name);
  let best = { target: null, score: 0 };
  for (const [target, syns] of Object.entries(SHEET_SYNONYMS)) {
    for (const s of syns) {
      const sc = similarity(n, s);
      if (sc > best.score) best = { target, score: sc };
    }
  }
  return best.score >= 0.55 ? best.target : null;
}

export function mapColumns(headers = [], expectedKeys = []) {
  const mapping = {}; // expectedKey -> actualHeader
  const details = [];
  const used = new Set();
  for (const key of expectedKeys) {
    const syns = SYNONYMS[key] || [key];
    let best = { header: null, score: 0, via: null };
    for (const h of headers) {
      if (used.has(h)) continue;
      for (const s of syns) {
        const sc = similarity(h, s);
        if (sc > best.score) best = { header: h, score: sc, via: s };
      }
    }
    if (best.header && best.score >= 0.45) {
      mapping[key] = best.header;
      used.add(best.header);
      details.push({ field: key, source: best.header, score: +best.score.toFixed(3), status: "mapeado" });
    } else {
      details.push({ field: key, source: null, score: +best.score.toFixed(3), status: "no_encontrado" });
    }
  }
  return { mapping, details };
}

export function remapRows(rows, mapping) {
  return rows.map((row) => {
    const out = {};
    for (const [key, src] of Object.entries(mapping)) out[key] = row[src];
    // keep unmapped too? not necessary
    return out;
  });
}

export function validateSheet(name, rows, requiredKeys) {
  const issues = [];
  const n = rows.length;
  const nulls = {};
  for (const k of requiredKeys) {
    let nullCount = 0;
    for (const r of rows) { const v = r[k]; if (v === null || v === undefined || String(v).trim() === "" || String(v).trim().toLowerCase() === "none") nullCount++; }
    nulls[k] = nullCount;
    if (nullCount > 0 && nullCount === n) issues.push({ nivel: "warning", msg: `${name}.${k}: vacío en todas las filas` });
  }
  return { rows: n, nulls, issues };
}
