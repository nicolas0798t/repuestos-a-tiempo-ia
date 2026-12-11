export function toNum(v, def = 0) {
  if (v === null || v === undefined || v === "") return def;
  if (typeof v === "number") return Number.isFinite(v) ? v : def;
  const s = String(v).trim().replace(/\./g, "").replace(",", ".");
  // If it looked like 1.234.567 (COP) the above breaks decimals; handle smartly
  const raw = String(v).trim();
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(raw)) {
    return parseFloat(raw.replace(/\./g, "").replace(",", ".")) || def;
  }
  if (/^-?\d+,\d+$/.test(raw)) return parseFloat(raw.replace(",", ".")) || def;
  const n = Number(raw.replace(/[^0-9eE+\-.]/g, ""));
  return Number.isFinite(n) ? n : def;
}
export function normStr(v) {
  return String(v ?? "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
}
export function normText(v) {
  return String(v ?? "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}
export function isYes(v) {
  const s = normText(v);
  return ["si", "s", "yes", "y", "1", "true", "x"].includes(s);
}
export function parseDate(v) {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date && !isNaN(v)) return v.toISOString().slice(0, 10);
  if (typeof v === "number") {
    // Excel serial date
    const d = new Date(Math.round((v - 25569) * 86400 * 1000));
    if (!isNaN(d) && d.getFullYear() > 1990 && d.getFullYear() < 2100) return d.toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  if (!s || s === "None" || s === "null") return null;
  // ISO or yyyy-mm-dd
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const d2 = s.match(/^(\d{2})[\/\-](\d{2})[\/\-](\d{4})/);
  if (d2) return `${d2[3]}-${d2[2]}-${d2[1]}`;
  const d = new Date(s);
  if (!isNaN(d) && d.getFullYear() > 1990 && d.getFullYear() < 2100) return d.toISOString().slice(0, 10);
  return null;
}
export function monthKey(dateStr) { return dateStr ? String(dateStr).slice(0, 7) : null; }
export function daysBetween(a, b) {
  if (!a || !b) return null;
  const da = new Date(a); const db = new Date(b);
  if (isNaN(da) || isNaN(db)) return null;
  return Math.round((db - da) / 86400000);
}
export function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }
export function avg(arr) { const a = arr.filter((x) => Number.isFinite(x)); return a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0; }
export function sum(arr) { return arr.reduce((s, x) => s + (Number(x) || 0), 0); }
export function groupBy(arr, keyFn) {
  const m = new Map();
  for (const it of arr) { const k = keyFn(it); if (!m.has(k)) m.set(k, []); m.get(k).push(it); }
  return m;
}
export function percentile(arr, p) {
  const a = arr.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return 0;
  const idx = (a.length - 1) * p; const lo = Math.floor(idx); const hi = Math.ceil(idx);
  return a[lo] + (a[hi] - a[lo]) * (idx - lo);
}
export function uid(prefix = "id") { return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`; }
export function safeDiv(a, b, def = 0) { return b === 0 || !Number.isFinite(b) ? def : a / b; }
export function round(v, d = 4) { const p = 10 ** d; return Math.round((Number(v) || 0) * p) / p; }


export const num = toNum;
export function round2(v) { return round(v, 2); }
export function normalizeId(v) { return String(v ?? '').trim().toUpperCase(); }
export function isABC(clase) { return ['A','B','C'].includes(String(clase||'').trim().toUpperCase()); }
export function toIso(d=new Date()) { return new Date(d).toISOString(); }
