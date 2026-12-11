export function fmtCOP(v) {
  const n = Number(v || 0);
  return n.toLocaleString("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });
}
export function fmtMCOP(v) {
  const n = Number(v || 0);
  return `${n.toLocaleString("es-CO", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} M COP`;
}
export function fmtNum(v, d=2) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "-";
  return n.toLocaleString("es-CO", { minimumFractionDigits: 0, maximumFractionDigits: d });
}
export function fmtPct(v, d=1) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "-";
  return `${n.toLocaleString("es-CO", { minimumFractionDigits: d, maximumFractionDigits: d })}%`;
}
export function cls(...a){ return a.filter(Boolean).join(" "); }
export function nivelColor(nivel="") {
  if (nivel.startsWith("1")) return "bg-red-100 text-red-800";
  if (nivel.startsWith("2")) return "bg-orange-100 text-orange-800";
  if (nivel.startsWith("3")) return "bg-amber-100 text-amber-800";
  return "bg-emerald-100 text-emerald-800";
}
export function claseColor(c="") {
  const k = String(c).toUpperCase();
  if (k==="B") return "bg-red-100 text-red-800";
  if (k==="A") return "bg-orange-100 text-orange-800";
  if (k==="C") return "bg-blue-100 text-blue-800";
  if (k==="D") return "bg-violet-100 text-violet-800";
  if (k==="E") return "bg-slate-200 text-slate-800";
  return "bg-slate-100 text-slate-700";
}
