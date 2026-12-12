const BASE = import.meta.env.VITE_API_BASE || "";
const TOKEN_KEY = "rt_token";
export const getToken = () => localStorage.getItem(TOKEN_KEY) || "";
export const setToken = (t) => { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); };
function authHeaders(extra = {}) {
  const t = getToken();
  return t ? { Authorization: `Bearer ${t}`, ...extra } : { ...extra };
}
function handle401() {
  localStorage.removeItem(TOKEN_KEY);
  window.dispatchEvent(new CustomEvent("rt-auth-expired"));
}

async function req(path, options = {}) {
  const res = await fetch(`${BASE}${path}`, {
    headers: authHeaders({ "Content-Type": "application/json", ...(options.headers || {}) }),
    ...options,
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (res.status === 401) handle401();
  if (!res.ok || data?.ok === false) {
    const msg = data?.error || data?.message || `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data;
}

export const api = {
  login: (username, password) => req("/api/auth/login", { method: "POST", body: JSON.stringify({ username, password }) }),
  me: () => req("/api/auth/me"),
  status: () => req("/api/status"),
  loadDefault: () => req("/api/ingest/load-default", { method: "POST" }),
  previewUpload: async (file) => {
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch(`${BASE}/api/ingest/preview`, { method: "POST", body: fd, headers: authHeaders() });
    const data = await res.json();
    if (!res.ok || data?.ok === false) throw new Error(data?.error || "Error analizando archivo");
    return data;
  },
  startUploadJob: async (file) => {
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch(`${BASE}/api/ingest/jobs`, { method: "POST", body: fd, headers: authHeaders() });
    const data = await res.json();
    if (!res.ok || data?.ok === false) throw new Error(data?.error || "Error iniciando carga");
    return data;
  },
  getUploadJob: (id) => req(`/api/ingest/jobs/${encodeURIComponent(id)}`),
  notifications: (rol, soloNoLeidas=false) => req(`/api/notifications?rol=${encodeURIComponent(rol)}${soloNoLeidas ? "&soloNoLeidas=true" : ""}`),
  unreadCount: (rol) => req(`/api/notifications/unread-count?rol=${encodeURIComponent(rol)}`),
  readNotification: (id) => req(`/api/notifications/${encodeURIComponent(id)}/read`, { method: "POST", body: "{}" }),
  readAllNotifications: (rol) => req("/api/notifications/read-all", { method: "POST", body: JSON.stringify({ rol }) }),
  upload: async (file) => {
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch(`${BASE}/api/ingest/upload`, { method: "POST", body: fd, headers: authHeaders() });
    const data = await res.json();
    if (!res.ok || data?.ok === false) throw new Error(data?.error || "Error subiendo archivo");
    return data;
  },
  resetDemo: () => req("/api/demo/reset", { method: "POST" }),
  kpis: (params={}) => req(`/api/kpis?${qs(params)}`),
  materials: (params={}) => req(`/api/materials?${qs(params)}`),
  material: (id) => req(`/api/materials/${encodeURIComponent(id)}`),
  correlation: (params={}) => req(`/api/correlation?${qs(params)}`),
  recommendations: (params={}) => req(`/api/recommendations?${qs(params)}`),
  backtest: (params={}) => req(`/api/backtest?${qs(params)}`),
  plans: () => req("/api/plans"),
  purchaseOrders: () => req("/api/purchase-orders"),
  createPO: (body) => req("/api/purchase-orders", { method: "POST", body: JSON.stringify(body) }),
  receivePO: (id, body) => req(`/api/purchase-orders/${encodeURIComponent(id)}/receive`, { method: "POST", body: JSON.stringify(body) }),
  reservations: () => req("/api/reservations"),
  createReservation: (body) => req("/api/reservations", { method: "POST", body: JSON.stringify(body) }),
  dispatchReservation: (id, body) => req(`/api/reservations/${encodeURIComponent(id)}/dispatch`, { method: "POST", body: JSON.stringify(body) }),
  closeReservation: (id, body) => req(`/api/reservations/${encodeURIComponent(id)}/close`, { method: "POST", body: JSON.stringify(body) }),
  cycleCounts: () => req("/api/cycle-counts"),
  createCycleCount: (body) => req("/api/cycle-counts", { method: "POST", body: JSON.stringify(body) }),
  criticalityRequests: () => req("/api/criticality-requests"),
  createCriticalityRequest: (body) => req("/api/criticality-requests", { method: "POST", body: JSON.stringify(body) }),
  resolveCriticalityRequest: (id, body) => req(`/api/criticality-requests/${encodeURIComponent(id)}/resolve`, { method: "POST", body: JSON.stringify(body) }),
  audit: () => req("/api/audit"),
  dashboard: () => req("/api/dashboard"),
  inventoryAlerts: (estado) => req(`/api/inventory-alerts${estado ? `?estado=${encodeURIComponent(estado)}` : ""}`),
  resolveAlert: (id, body={}) => req(`/api/inventory-alerts/${encodeURIComponent(id)}/resolve`, { method: "POST", body: JSON.stringify(body) }),
  validateInventory: (body={}) => req("/api/inventory/validate", { method: "POST", body: JSON.stringify(body) }),
};

function qs(obj) {
  const p = new URLSearchParams();
  for (const [k,v] of Object.entries(obj||{})) {
    if (v === undefined || v === null || v === "") continue;
    p.set(k, String(v));
  }
  return p.toString();
}

