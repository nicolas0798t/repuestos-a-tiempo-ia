import { round } from "../utils.js";

export const CORR_VARIABLES = [
  { key: "utilidad_operativa", label: "Utilidad Operativa (U_i)" },
  { key: "demora_catalogo_dias", label: "Demora Catálogo (días)" },
  { key: "retraso_proveedor_dias", label: "Retraso Proveedor Real (días)" },
  { key: "demora_efectiva_dias", label: "Demora Efectiva (días)" },
  { key: "costo_unitario_cop", label: "Precio Unitario (COP)" },
  { key: "stock_fisico", label: "Stock Físico" },
  { key: "posicion_inventario", label: "Posición Inventario" },
  { key: "unidades_compradas_60m", label: "Unidades Compradas 60m" },
  { key: "consumo_60m", label: "Consumo 60m" },
  { key: "faltantes_60m", label: "Faltantes 60m" },
  { key: "cantidad_instalada", label: "Cantidad Instalada" },
  { key: "score_criticidad", label: "Score Criticidad" },
];

export function pearson(xs, ys) {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return 0;
  let sx=0, sy=0, sxx=0, syy=0, sxy=0, count=0;
  for (let i=0;i<n;i++){
    const x = Number(xs[i]); const y = Number(ys[i]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    sx+=x; sy+=y; sxx+=x*x; syy+=y*y; sxy+=x*y; count++;
  }
  if (count < 3) return 0;
  const num = count*sxy - sx*sy;
  const den = Math.sqrt((count*sxx - sx*sx) * (count*syy - sy*sy));
  if (den === 0) return 0;
  return clampR(num/den);
}
function clampR(v){ return Math.max(-1, Math.min(1, v)); }

export function correlationMatrix(materials) {
  const vars = CORR_VARIABLES;
  const matrix = [];
  for (let i = 0; i < vars.length; i++) {
    const row = [];
    for (let j = 0; j < vars.length; j++) {
      const xs = materials.map((m) => Number(m[vars[i].key]) || 0);
      const ys = materials.map((m) => Number(m[vars[j].key]) || 0);
      row.push(round(pearson(xs, ys), 4));
    }
    matrix.push(row);
  }

  // top pairs
  const pairs = [];
  for (let i = 0; i < vars.length; i++) {
    for (let j = i+1; j < vars.length; j++) {
      const r = matrix[i][j];
      pairs.push({ a: vars[i].key, aLabel: vars[i].label, b: vars[j].key, bLabel: vars[j].label, r, abs: Math.abs(r) });
    }
  }
  pairs.sort((a,b)=>b.abs - a.abs);
  const top = pairs.slice(0, 12).map((p) => ({ ...p, interpretacion: interpret(p) }));

  return { variables: vars, matrix, top, pairsCount: pairs.length };
}

function interpret(p) {
  const dir = p.r > 0 ? "directa" : "inversa";
  const mag = p.abs >= 0.7 ? "fuerte" : p.abs >= 0.4 ? "moderada" : p.abs >= 0.2 ? "débil" : "muy débil";
  const a = p.aLabel; const b = p.bLabel;
  // Specific operational readings for key pairs
  const key = [p.a, p.b].sort().join("|");
  if (key === ["demora_efectiva_dias","score_criticidad"].sort().join("|"))
    return `Correlación ${mag} ${dir}: a mayor demora efectiva, ${p.r>0?"tiende a subir":"tiende a bajar"} el score de criticidad (impacta ventana de riesgo).`;
  if (key === ["demora_catalogo_dias","retraso_proveedor_dias"].sort().join("|"))
    return `Correlación ${mag} ${dir}: el lead time de catálogo ${p.r>0?"se asocia":"no se asocia"} con retrasos reales del proveedor (señal de cuello de botella estructural vs. ejecución).`;
  if (key === ["faltantes_60m","score_criticidad"].sort().join("|"))
    return `Correlación ${mag} ${dir}: materiales con más faltantes históricos ${p.r>0?"concentran":"no concentran"} mayor criticidad; priorizar cobertura.`;
  if (key === ["costo_unitario_cop","score_criticidad"].sort().join("|"))
    return `Correlación ${mag} ${dir}: el precio unitario ${p.r>0?"empuja":"no empuja"} la criticidad vía impacto financiero (P_i).`;
  if (key === ["consumo_60m","unidades_compradas_60m"].sort().join("|"))
    return `Correlación ${mag} ${dir}: coherencia entre demanda histórica y compras ejecutadas.`;
  return `Correlación ${mag} ${dir} entre ${a} y ${b} (r=${p.r}).`;
}


export function computeCorrelationMatrix(materials) {
  return correlationMatrix(materials);
}
export function topCorrelations(corrResult, n=12) {
  return (corrResult?.top || []).slice(0,n);
}
export function heatmapValues(corrResult) {
  const vars = corrResult?.variables || CORR_VARIABLES;
  const matrix = corrResult?.matrix || [];
  const out = [];
  for (let i=0;i<vars.length;i++) {
    for (let j=0;j<vars.length;j++) {
      out.push({ x: vars[j].key, y: vars[i].key, xLabel: vars[j].label, yLabel: vars[i].label, value: matrix?.[i]?.[j] ?? 0 });
    }
  }
  return out;
}
