import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  LayoutDashboard, Boxes, Package, Wrench, BarChart3, Settings, Search, Bell, ChevronDown,
  AlertTriangle, TrendingUp, TrendingDown, Clock, CheckCircle2, Plus, Minus, SlidersHorizontal,
  MapPin, ClipboardList, FileDown, Send, X, ShieldCheck, Factory, ArrowUpRight, ArrowDownRight,
  Activity, Truck, RefreshCw, Filter, Info, ShoppingCart, Upload
} from "lucide-react";
import {
  PieChart, Pie, Cell, ResponsiveContainer, Tooltip, BarChart, Bar, XAxis, YAxis, CartesianGrid,
  Legend, LineChart, Line, ReferenceLine, ComposedChart, Area
} from "recharts";
import { api, getToken, setToken } from "./api";
import { fmtCOP, fmtNum, fmtPct, cls, nivelColor, claseColor } from "./utils/format";

/* ----------------------------- Theme / Roles ----------------------------- */
const ROLES = {
  bodega: {
    id: "bodega",
    label: "Administrador de Bodega",
    short: "Bodega",
    accent: "#F97316",
    accentSoft: "#FFF7ED",
    accentMid: "#FDBA74",
    accentDark: "#EA580C",
    nav: [
      { id: "dashboard", label: "Panel principal", icon: LayoutDashboard },
      { id: "inventario", label: "Inventario", icon: Boxes },
      { id: "movimientos", label: "Movimientos", icon: ArrowUpRight },
      { id: "alertas", label: "Alertas", icon: AlertTriangle, badgeKey: "alertas" },
      { id: "pedidos", label: "Pedidos", icon: Truck, badgeKey: "pedidos" },
    ],
    subtitle: "Control operativo de existencias, ubicaciones y movimientos físicos.",
  },
  mantenimiento: {
    id: "mantenimiento",
    label: "Responsable de Mantenimiento",
    short: "Mantenimiento",
    accent: "#5B46F6",
    accentSoft: "#EEF2FF",
    accentMid: "#A5B4FC",
    accentDark: "#4F46E5",
    nav: [
      { id: "dashboard", label: "Panel principal", icon: LayoutDashboard },
      { id: "planes", label: "Planes", icon: ClipboardList, badgeKey: "planes" },
      { id: "solicitudes", label: "Solicitudes", icon: Package },
      { id: "alertas", label: "Alertas", icon: AlertTriangle, badgeKey: "alertas" },
    ],
    subtitle: "Planificación de mantenimientos, repuestos y continuidad operativa.",
  },
  planificador: {
    id: "planificador",
    label: "Planificador de Inventarios (ADIN)",
    short: "Planificador ADIN",
    accent: "#00855A",
    accentSoft: "#ECFDF5",
    accentMid: "#6EE7B7",
    accentDark: "#059669",
    nav: [
      { id: "dashboard", label: "Panel principal", icon: LayoutDashboard },
      { id: "cola", label: "Cola de prioridad", icon: BarChart3 },
      { id: "simulador", label: "Simulador ADIN", icon: SlidersHorizontal },
      { id: "correlacion", label: "Correlación", icon: Activity },
    ],
    subtitle: "Decisiones prescriptivas de compra basadas en criticidad, riesgo y costo.",
  },
};

const fmtDate = (v) => {
  if (!v) return "-";
  const s = String(v).slice(0, 16).replace("T", " ");
  return s;
};
const moneyM = (v) => `$${fmtNum((Number(v)||0)/1000000, 1)}M`;
const moneyFullM = (v) => `$${fmtNum(Number(v)||0, 1)}M COP`;

export default function App() {
  const [role, setRole] = useState("bodega");
  const [activeNav, setActiveNav] = useState("dashboard");
  const [status, setStatus] = useState({ loaded: false });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [globalSearch, setGlobalSearch] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  // shared data
  const [kpis, setKpis] = useState(null);
  const [materials, setMaterials] = useState([]);
  const [dashboard, setDashboard] = useState(null);
  const [orders, setOrders] = useState([]);
  const [plans, setPlans] = useState([]);
  const [reservations, setReservations] = useState([]);
  const [recs, setRecs] = useState([]);
  const [corr, setCorr] = useState(null);
  const [backtest, setBacktest] = useState(null);

  const [weights, setWeights] = useState({ w_utilidad: 0.35, w_demora: 0.25, w_precio: 0.20, w_riesgo: 0.20 });
  const [horizon, setHorizon] = useState(null); // null = horizonte de Parametros por material (1 o 2 años)
  const [budgetMcop, setBudgetMcop] = useState(500);

  // modals
  const [modal, setModal] = useState(null); // {type, payload}

  // notificaciones por rol (campana)
  const [notifs, setNotifs] = useState([]);
  const [unread, setUnread] = useState(0);
  const [bellOpen, setBellOpen] = useState(false);
  const [toast, setToast] = useState(null);
  const seenNotifIds = useRef(new Set());
  const firstNotifLoad = useRef(true);

  const theme = ROLES[role];
  const bump = () => setRefreshKey((k) => k + 1);
  const flash = (msg) => { setNotice(msg); setTimeout(() => setNotice(""), 3500); };
  const fail = (e) => setError(e?.message || String(e));

  useEffect(() => { if (error) { const t = setTimeout(() => setError(""), 6000); return () => clearTimeout(t); } }, [error]);

  // initial load
  useEffect(() => { (async () => {
    try {
      setLoading(true);
      let s = await api.status();
      if (!s.loaded) s = await api.loadDefault();
      setStatus(s);
    } catch (e) { fail(e); } finally { setLoading(false); }
  })(); }, []);

  const params = useMemo(() => ({ ...weights, ...(horizon != null ? { horizon } : {}), budget_mcop: budgetMcop }), [weights, horizon, budgetMcop]);

  const fetchNotifs = async () => {
    try {
      const r = await api.notifications(role);
      const list = r.notifications || [];
      setNotifs(list);
      setUnread(r.unread ?? list.filter(n => !n.leida).length);
      const criticasNuevas = list.filter(n => !n.leida && (n.severidad === "critica" || n.severidad === "alta") && !seenNotifIds.current.has(n.id));
      if (!firstNotifLoad.current && criticasNuevas.length && !toast) setToast(criticasNuevas[0]);
      list.forEach(n => seenNotifIds.current.add(n.id));
      firstNotifLoad.current = false;
    } catch {}
  };
  useEffect(() => {
    if (!status.loaded) return;
    fetchNotifs();
    const iv = setInterval(fetchNotifs, 8000);
    return () => clearInterval(iv);
    // eslint-disable-next-line
  }, [status.loaded, role]);
  useEffect(() => { if (toast) { const t = setTimeout(() => setToast(null), 6000); return () => clearTimeout(t); } }, [toast]);

  // load all data
  const loadAll = async () => {
    if (!status.loaded) return;
    try {
      const [k, m, d, o, p, r, rec, co, bt] = await Promise.all([
        api.kpis(params), api.materials(params), api.dashboard(), api.purchaseOrders(),
        api.plans(), api.reservations(), api.recommendations(params), api.correlation(params), api.backtest(params)
      ]);
      setKpis(k.kpis); setMaterials(m.materials || []); setDashboard(d.dashboard || null);
      setOrders(o.orders || []); setPlans(p.plans || []); setReservations(r.reservations || []);
      setRecs(rec.recommendations || []); setCorr(co); setBacktest(bt);
      fetchNotifs();
    } catch (e) { fail(e); }
  };
  useEffect(() => { loadAll(); /* eslint-disable-next-line */ }, [status.loaded, refreshKey, params.w_utilidad, params.w_demora, params.w_precio, params.w_riesgo, params.horizon, params.budget_mcop]);

  const badges = useMemo(() => {
    const alertCount = (dashboard?.alertsActivasTotal ?? dashboard?.alerts?.length ?? 0) + (materials.filter(m => (m.clase==='A'||m.clase==='B'||m.clase==='C') && m.posicion_neta <= m.pp_operativo).length > 0 ? 1 : 0);
    const pedidos = orders.filter(o => o.estado === 'Abierta').length;
    const planesDef = plans.filter(p => String(p.estado).toLowerCase()==='pendiente' && p.tiene_deficit).length;
    return { alertas: alertCount > 0 ? Math.min(alertCount, 99) : null, pedidos: pedidos > 0 ? pedidos : null, planes: planesDef > 0 ? planesDef : null };
  }, [dashboard, materials, orders, plans]);

  const onRoleChange = (r) => { setRole(r); setActiveNav("dashboard"); };

  const openModal = (type, payload=null) => setModal({ type, payload });
  const closeModal = () => setModal(null);
  const refreshStatus = async () => { const s = await api.status(); setStatus(s); return s; };

  // Auth: si el backend exige login (401 en /api/auth/me), mostrar pantalla de acceso
  const [authRequired, setAuthRequired] = useState(false);
  const [currentUser, setCurrentUser] = useState(null);
  const [loginUser, setLoginUser] = useState("");
  const [loginPass, setLoginPass] = useState("");
  const [loginError, setLoginError] = useState("");
  useEffect(() => {
    (async () => {
      try {
        const r = await api.me();
        if (r.user) setCurrentUser(r.user);
      } catch (e) {
        if (String(e.message || "").toLowerCase().includes("token")) setAuthRequired(true);
      }
    })();
    const onExpired = () => { setAuthRequired(true); setCurrentUser(null); };
    window.addEventListener("rt-auth-expired", onExpired);
    return () => window.removeEventListener("rt-auth-expired", onExpired);
  }, []);
  const doLogin = async (e) => {
    e.preventDefault();
    setLoginError("");
    try {
      const r = await api.login(loginUser.trim(), loginPass);
      setToken(r.access_token);
      setCurrentUser(r.user);
      setAuthRequired(false);
      if (r.user?.rol && ROLES[r.user.rol]) setRole(r.user.rol);
      flash(`Sesión iniciada como ${r.user?.username} (${r.user?.rol}).`);
      bump();
    } catch (err) {
      setLoginError(err.message || "Credenciales inválidas");
    }
  };

  const ctx = {
    theme, role, activeNav, setActiveNav, globalSearch, kpis, materials, dashboard, orders, plans, reservations, recs, corr, backtest,
    weights, setWeights, horizon, setHorizon, budgetMcop, setBudgetMcop, params,
    openModal, closeModal, bump, flash, fail, refreshKey, refreshStatus, status
  };

  return (
    <div className="min-h-screen bg-[#F4F6F9] flex">
      <Sidebar role={role} onRoleChange={onRoleChange} activeNav={activeNav} setActiveNav={setActiveNav} badges={badges} theme={theme} counts={status.counts} />
      <div className="flex-1 min-w-0 flex flex-col">
        <Topbar theme={theme} globalSearch={globalSearch} setGlobalSearch={setGlobalSearch} role={role} notifs={notifs} unread={unread} bellOpen={bellOpen} setBellOpen={setBellOpen}
          onReadNotif={async (id) => { try { await api.readNotification(id); fetchNotifs(); } catch {} }}
          onReadAll={async () => { try { await api.readAllNotifications(role); fetchNotifs(); } catch {} }} />
        <main className="flex-1 p-6 space-y-5 overflow-auto">
          {error && <NoticeBar kind="error" msg={error} onClose={()=>setError("")} />}
          {notice && <NoticeBar kind="ok" msg={notice} onClose={()=>setNotice("")} />}
          {loading && <div className="card-surface p-10 text-center text-slate-500">Cargando datos del inventario...</div>}
          {!loading && !status.loaded && (
            <div className="card-surface p-10 text-center">
              <DatabaseIcon />
              <h2 className="text-lg font-semibold mt-3">Sin datos cargados</h2>
              <p className="text-sm text-slate-500 mt-1">Coloca el Excel en <code>./data</code> y recarga, o súbelo directamente aquí (en despliegues nuevos no hay Excel en el servidor).</p>
              <div className="flex flex-wrap gap-2 justify-center mt-4">
                <button className="btn-primary-role" style={{background:theme.accent}} onClick={async()=>{try{const s=await api.loadDefault(); setStatus(s); bump();}catch(e){fail(e);}}}>Cargar Excel desde ./data</button>
                <input type="file" accept=".xlsx,.xls" className="hidden" id="nodata-file" onChange={async(e)=>{const f=e.target.files?.[0]; if(!f) return; try{ await api.upload(f); await refreshStatus(); flash("Excel cargado correctamente."); bump(); }catch(err){ fail(err); } }} />
                <label htmlFor="nodata-file" className="btn-secondary-soft cursor-pointer inline-flex items-center"><Upload size={16}/>Subir Excel del reto</label>
              </div>
            </div>
          )}
          {!loading && status.loaded && role === "bodega" && <BodegaView {...ctx} />}
          {!loading && status.loaded && role === "mantenimiento" && <MantenimientoView {...ctx} />}
          {!loading && status.loaded && role === "planificador" && <PlanificadorView {...ctx} />}
        </main>
      </div>
      {authRequired && (
        <div className="fixed inset-0 z-[70] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={doLogin} className="bg-white rounded-3xl shadow-2xl w-full max-w-sm p-8">
            <div className="text-center">
              <div className="text-2xl font-extrabold tracking-tight">eco<span style={{color:"#84BD00"}}>petrol</span></div>
              <div className="text-sm text-slate-500 mt-1">Inventarios Inteligentes · acceso por rol</div>
            </div>
            <div className="space-y-3 mt-6">
              <div><label className="label-soft">Usuario</label><input className="input-soft" value={loginUser} onChange={e=>setLoginUser(e.target.value)} placeholder="bodega / mantenimiento / planificador / admin" autoFocus /></div>
              <div><label className="label-soft">Contraseña</label><input type="password" className="input-soft" value={loginPass} onChange={e=>setLoginPass(e.target.value)} placeholder="••••••••" /></div>
              {loginError && <div className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-xl p-3">{loginError}</div>}
              <button type="submit" className="btn-primary-role w-full justify-center" style={{background: theme.accent}}>Ingresar</button>
              <div className="text-[11px] text-slate-400 text-center leading-relaxed">Usuarios demo: <span className="font-semibold">bodega</span> · <span className="font-semibold">mantenimiento</span> · <span className="font-semibold">planificador</span> · <span className="font-semibold">admin</span> (claves: el rol + 123; admin: admin123). Cambiar en producción.</div>
            </div>
          </form>
        </div>
      )}
      {toast && (
        <div className="fixed top-20 right-6 z-[60] w-[360px] bg-white rounded-2xl shadow-xl border border-slate-200 overflow-hidden" style={{borderLeft:`6px solid ${notifColor(toast)}`}}>
          <div className="p-4">
            <div className="flex items-start justify-between gap-2">
              <div className="text-sm font-bold" style={{color: notifColor(toast)}}>{toast.severidad === "critica" ? "✕ CRÍTICA" : "⚠ ALTA"} · {toast.titulo}</div>
              <button onClick={() => setToast(null)} className="text-slate-400 hover:text-slate-700"><X size={15}/></button>
            </div>
            <div className="text-xs text-slate-600 mt-1">{toast.mensaje}</div>
            <button onClick={() => { setToast(null); setBellOpen(true); }} className="mt-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg px-3 py-1.5">Ver en notificaciones</button>
          </div>
        </div>
      )}
      {modal && <ActionModal modal={modal} onClose={closeModal} ctx={ctx} />}
    </div>
  );
}

function DatabaseIcon(){ return <div className="mx-auto w-12 h-12 rounded-2xl bg-slate-100 flex items-center justify-center text-slate-400"><Boxes size={24}/></div>; }

function NoticeBar({kind,msg,onClose}){
  const styles = kind==='error' ? 'bg-red-50 border-red-200 text-red-700' : 'bg-emerald-50 border-emerald-200 text-emerald-800';
  return <div className={cls('border px-4 py-3 rounded-xl text-sm flex justify-between gap-3', styles)}><span>{msg}</span><button onClick={onClose} className="opacity-70 hover:opacity-100"><X size={16}/></button></div>;
}
/* --------------------------------- Shell --------------------------------- */
function Sidebar({ role, onRoleChange, activeNav, setActiveNav, badges, theme, counts }) {
  const roleObj = ROLES[role];
  return (
    <aside className="w-64 min-h-screen flex flex-col text-white relative overflow-hidden" style={{background:'#161D26'}}>
      <div className="absolute inset-x-0 bottom-0 h-64 opacity-20 pointer-events-none" style={{backgroundImage:'radial-gradient(circle at 20% 80%, #84BD00 0, transparent 35%), radial-gradient(circle at 80% 90%, #2d3b4a 0, transparent 40%)'}} />
      <div className="px-5 pt-6 pb-5 border-b border-white/10 relative">
        <div className="flex items-center gap-2">
          <span className="text-[28px] font-extrabold tracking-tight lowercase leading-none">eco</span>
          <span className="text-[28px] font-extrabold tracking-tight lowercase leading-none">petrol</span>
          <span className="inline-block w-6 h-6 -ml-1 -mt-3">
            <svg viewBox="0 0 24 24" fill="none"><path d="M4 14c2-6 8-10 15-10-2 1-4 3-5 6 3 0 5 1 6 3-3 1-6 2-9 1-2 2-4 4-7 5 0-2 0-3 0-5Z" fill="#84BD00"/></svg>
          </span>
        </div>
        <div className="text-[13px] text-white/60 mt-1 font-medium tracking-wide">Inventarios Inteligentes</div>
      </div>

      <div className="px-4 pt-5 pb-3 relative">
        <label className="text-[10px] uppercase tracking-wider text-white/40 font-semibold block mb-2">Perfil activo</label>
        <div className="relative">
          <select value={role} onChange={(e)=>onRoleChange(e.target.value)} className="w-full appearance-none bg-[#1F2B37] border border-white/10 rounded-xl px-3.5 py-3 pr-9 text-sm font-medium text-white focus:outline-none focus:ring-2" style={{focusRingColor: theme.accent}}>
            {Object.values(ROLES).map(r => <option key={r.id} value={r.id} style={{color:'#111'}}>{r.label}</option>)}
          </select>
          <ChevronDown size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-white/60 pointer-events-none" />
        </div>
      </div>

      <nav className="px-3 py-3 flex-1 relative space-y-1">
        {roleObj.nav.map(item => {
          const Icon = item.icon;
          const active = activeNav === item.id;
          const badge = item.badgeKey ? badges[item.badgeKey] : null;
          return (
            <button key={item.id} onClick={()=>setActiveNav(item.id)}
              className={cls("w-full flex items-center gap-3 px-3.5 py-3 rounded-xl text-sm font-medium transition-all", active ? "text-white shadow-sm" : "text-white/70 hover:text-white hover:bg-white/5")}
              style={active ? {background: theme.accent} : {}}>
              <Icon size={18} />
              <span className="flex-1 text-left">{item.label}</span>
              {badge ? <span className="min-w-5 h-5 px-1.5 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center">{badge}</span> : null}
            </button>
          );
        })}
      </nav>

      <div className="p-3 border-t border-white/10 relative">
        <button className="w-full flex items-center gap-3 px-3.5 py-3 rounded-xl text-sm text-white/60 hover:text-white hover:bg-white/5">
          <Settings size={18} /> Configuración
        </button>
        <div className="mt-3 px-3.5 py-3 rounded-xl bg-white/5 border border-white/5">
          <div className="text-[10px] uppercase tracking-wider text-white/40 mb-1">Fuente de datos</div>
          <div className="text-xs text-white/80 font-medium">Reto 3 · Bodegas Ecopetrol</div>
          <div className="text-[11px] text-white/50 mt-0.5">{counts?.Catalogo ?? 100} materiales · 60 meses</div>
        </div>
      </div>
    </aside>
  );
}

function notifColor(n) {
  const nv = Number(n?.nivel_criticidad);
  if (n?.severidad === "critica" || nv === 1) return "#DC2626";
  if (n?.severidad === "alta" || nv === 2) return "#EA580C";
  if (n?.severidad === "media" || nv === 3) return "#D97706";
  if (nv === 4) return "#0284C7";
  return "#64748B";
}

function Topbar({ theme, globalSearch, setGlobalSearch, role, notifs = [], unread = 0, bellOpen = false, setBellOpen, onReadNotif, onReadAll }) {
  return (
    <header className="bg-[#F4F6F9]/80 backdrop-blur sticky top-0 z-20 px-6 pt-5 pb-4">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-11 h-11 rounded-xl flex items-center justify-center" style={{background: theme.accentSoft, color: theme.accent}}>
            <RoleIcon roleId={theme.id} />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-slate-900 leading-tight">{theme.label}</h1>
            <p className="text-sm text-slate-500 mt-0.5">{theme.subtitle}</p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <div className="relative">
            <Search size={16} className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" />
            <input value={globalSearch} onChange={e=>setGlobalSearch(e.target.value)} placeholder="Buscar material, equipo u orden..." className="w-[320px] pl-10 pr-4 py-2.5 rounded-full bg-white border border-slate-200/80 shadow-sm text-sm focus:outline-none focus:ring-2 focus:ring-slate-200" />
          </div>
          <div className="relative">
            <button onClick={() => setBellOpen && setBellOpen(!bellOpen)} className="relative w-10 h-10 rounded-full bg-white border border-slate-200/80 shadow-sm flex items-center justify-center text-slate-600 hover:bg-slate-50" title="Notificaciones de otros roles">
              <Bell size={18} />
              {unread > 0 && <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center ring-2 ring-white">{unread > 99 ? "99+" : unread}</span>}
            </button>
            {bellOpen && (
              <div className="absolute right-0 top-12 w-[400px] max-w-[92vw] bg-white rounded-2xl shadow-2xl border border-slate-200 z-50 overflow-hidden">
                <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100">
                  <div className="text-sm font-bold text-slate-800">Notificaciones · {theme.short}</div>
                  {unread > 0 && <button onClick={() => onReadAll && onReadAll()} className="text-xs font-semibold text-slate-500 hover:text-slate-800">Marcar todas como leídas</button>}
                </div>
                <div className="max-h-[380px] overflow-y-auto">
                  {notifs.length === 0 && <div className="p-6 text-center text-sm text-slate-400">Sin notificaciones para este rol.</div>}
                  {notifs.map(n => (
                    <button key={n.id} onClick={() => onReadNotif && onReadNotif(n.id)} className={cls("w-full text-left px-4 py-3 border-b border-slate-50 hover:bg-slate-50/80", !n.leida && "bg-slate-50/70")} style={{borderLeft:`5px solid ${notifColor(n)}`}}>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-bold" style={{color: notifColor(n)}}>{n.severidad === "critica" ? "✕ CRÍTICA" : n.severidad === "alta" ? "⚠ ALTA" : n.severidad === "media" ? "MEDIA" : n.severidad === "baja" ? "BAJA" : "INFO"}</span>
                        {n.nivel_criticidad && <span className="pill" style={{background:`${notifColor(n)}1A`, color: notifColor(n)}}>Nivel {n.nivel_criticidad}</span>}
                        {n.clase && <span className="pill bg-slate-100 text-slate-600">Clase {n.clase}</span>}
                        {!n.leida && <span className="w-2 h-2 rounded-full bg-red-500 ml-auto"></span>}
                      </div>
                      <div className={cls("text-sm mt-1", !n.leida ? "font-semibold text-slate-800" : "text-slate-600")}>{n.titulo}</div>
                      <div className="text-xs text-slate-500 mt-0.5">{n.mensaje}</div>
                      <div className="text-[11px] text-slate-400 mt-1">{n.id_material || ""} · {String(n.creada_en || "").replace("T", " ").slice(0, 16)}</div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
          <div className="flex items-center gap-2 pl-2">
            <div className="w-9 h-9 rounded-full flex items-center justify-center text-white text-xs font-bold" style={{background:`linear-gradient(135deg, ${theme.accent}, ${theme.accentDark})`}}>SA</div>
            <div className="hidden md:block">
              <div className="text-sm font-semibold text-slate-800 leading-tight">Sara Angarita</div>
              <div className="text-[11px] text-slate-500">{theme.short}</div>
            </div>
          </div>
        </div>
      </div>
    </header>
  );
}

function RoleIcon({roleId}) {
  if (roleId==='bodega') return <Boxes size={20} />;
  if (roleId==='mantenimiento') return <Wrench size={20} />;
  return <BarChart3 size={20} />;
}

/* ------------------------------ Shared UI ------------------------------ */
function KpiCard({ icon: Icon, label, value, sub, pill, pillTone="neutral", tint, accent }) {
  const pillStyles = {
    neutral: "bg-slate-100 text-slate-600",
    green: "bg-emerald-50 text-emerald-600",
    amber: "bg-amber-50 text-amber-600",
    red: "bg-red-50 text-red-600",
    purple: "bg-indigo-50 text-indigo-600",
    blue: "bg-blue-50 text-blue-600",
  };
  return (
    <div className={cls("card-surface p-5 relative overflow-hidden")} style={tint ? {background: tint} : {}}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm text-slate-500 font-medium">{label}</div>
          <div className="mt-2 text-[28px] leading-none font-bold text-slate-900 tabular-nums tracking-tight">{value}</div>
          <div className="mt-2 flex items-center gap-2 flex-wrap">
            {pill && <span className={cls("pill", pillStyles[pillTone] || pillStyles.neutral)}>{pill}</span>}
            {sub && <span className="text-xs text-slate-500">{sub}</span>}
          </div>
        </div>
        <div className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0" style={{background: `${accent}15`, color: accent}}>
          <Icon size={20} />
        </div>
      </div>
    </div>
  );
}

function SectionCard({ title, subtitle, right, children, className="" }) {
  return (
    <div className={cls("card-surface p-5", className)}>
      <div className="flex items-start justify-between gap-3 mb-4">
        <div>
          <h3 className="text-[17px] font-bold text-slate-900">{title}</h3>
          {subtitle && <p className="text-sm text-slate-500 mt-0.5">{subtitle}</p>}
        </div>
        {right}
      </div>
      {children}
    </div>
  );
}

function Pill({ tone="slate", children }) {
  const map = {
    red: "bg-red-50 text-red-600",
    amber: "bg-amber-50 text-amber-600",
    green: "bg-emerald-50 text-emerald-600",
    blue: "bg-indigo-50 text-indigo-600",
    purple: "bg-indigo-50 text-indigo-600",
    slate: "bg-slate-100 text-slate-600",
    orange: "bg-orange-50 text-orange-600",
  };
  return <span className={cls("pill", map[tone]||map.slate)}>{children}</span>;
}

function critTone(nivel="") {
  const n = String(nivel);
  if (n.startsWith("1") || /cr[ií]tico extremo/i.test(n)) return "red";
  if (n.startsWith("2") || /alto/i.test(n)) return "amber";
  if (n.startsWith("3") || /medio/i.test(n)) return "blue";
  return "green";
}
function claseTone(c="") {
  const k = String(c).toUpperCase();
  if (k==="A") return "orange";
  if (k==="B") return "red";
  if (k==="C") return "blue";
  if (k==="D") return "purple";
  if (k==="E") return "slate";
  return "slate";
}

function Empty({ text="Sin datos para mostrar." }) {
  return <div className="py-10 text-center text-sm text-slate-400">{text}</div>;
}

function ModalShell({ title, subtitle, onClose, children, wide=false }) {
  return (
    <div className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-[2px] flex items-center justify-center p-4" onClick={onClose}>
      <div className={cls("bg-white rounded-2xl shadow-2xl border border-slate-100 w-full max-h-[90vh] overflow-auto", wide?"max-w-3xl":"max-w-lg")} onClick={e=>e.stopPropagation()}>
        <div className="px-6 py-5 border-b border-slate-100 flex items-start justify-between gap-4">
          <div><h3 className="text-lg font-bold text-slate-900">{title}</h3>{subtitle && <p className="text-sm text-slate-500 mt-0.5">{subtitle}</p>}</div>
          <button onClick={onClose} className="w-9 h-9 rounded-lg hover:bg-slate-100 flex items-center justify-center text-slate-400"><X size={18}/></button>
        </div>
        <div className="p-6">{children}</div>
      </div>
    </div>
  );
}

function FilterChips({ items, value, onChange, accent }) {
  return (
    <div className="flex flex-wrap gap-2">
      {items.map(it => {
        const active = value === it.value;
        return (
          <button key={String(it.value)} onClick={()=>onChange(it.value)}
            className={cls("px-3 py-1.5 rounded-full text-xs font-semibold border transition-all", active ? "text-white border-transparent" : "bg-white text-slate-600 border-slate-200 hover:border-slate-300")}
            style={active?{background: accent}:{} }>
            {it.label}
          </button>
        );
      })}
    </div>
  );
}

function MiniStat({ label, value, color }) {
  return (
    <div className="flex items-center justify-between py-2">
      <div className="flex items-center gap-2 text-sm text-slate-600">
        <span className="w-2.5 h-2.5 rounded-full" style={{background:color}}></span>{label}
      </div>
      <span className="text-sm font-semibold text-slate-800 tabular-nums">{value}</span>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                                BODEGA VIEW                                 */
/* -------------------------------------------------------------------------- */
function BodegaView(ctx) {
  const { kpis, dashboard, materials, orders, reservations, activeNav, globalSearch, theme, openModal, bump, flash, fail } = ctx;
  const d = dashboard || {};
  const search = globalSearch.trim().toLowerCase();

  const entradas30 = d.entradas30 || 0;
  const salidas30 = d.salidas30 || 0;
  const totalStock = d.totalStock || 0;
  const openOrders = orders.filter(o=>o.estado==='Abierta');
  const filteredOrders = openOrders.filter(o => !search || [o.id_oc,o.id_material,o.descripcion].some(v=>String(v||'').toLowerCase().includes(search)));
  const movements = (d.movements||[]).filter(m => !search || [m.material,m.tipo,m.responsable,m.ref].some(v=>String(v||'').toLowerCase().includes(search)));

  const belowMin = materials.filter(m => (m.clase==='A'||m.clase==='B'||m.clase==='C') && m.posicion_neta < m.pp_operativo);
  const aboveMax = materials.filter(m => (m.clase==='A'||m.clase==='B'||m.clase==='C') && Number(m.sm_vigente)>0 && m.stock_fisico > m.sm_vigente);

  const showMov = activeNav === 'dashboard' || activeNav === 'movimientos';
  const showInv = activeNav === 'dashboard' || activeNav === 'inventario';
  const showPedidos = activeNav === 'dashboard' || activeNav === 'pedidos';
  const showAlertas = activeNav === 'dashboard' || activeNav === 'alertas';

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        <KpiCard icon={Boxes} accent={theme.accent} label="Existencias totales" value={fmtNum(totalStock,0)} sub="unidades en stock físico" pill={`${materials.length} SKUs`} pillTone="neutral" />
        <KpiCard icon={CheckCircle2} accent="#10B981" label="Disponibilidad física" value={`${fmtNum(d.disponibilidadPct||0,1)}%`} sub="materiales A/B/C en rango" pill="Saludable" pillTone="green" tint="#F0FBF7" />
        <KpiCard icon={ArrowDownRight} accent="#3B82F6" label="Entradas (30 días)" value={fmtNum(entradas30,0)} sub={`Mes ${String(d.lastMonth||'').slice(0,7) || 'reciente'}`} pill="Entradas" pillTone="blue" />
        <KpiCard icon={ArrowUpRight} accent="#6366F1" label="Salidas (30 días)" value={fmtNum(salidas30,0)} sub="consumo real del periodo" pill="Salidas" pillTone="purple" />
      </div>

      {activeNav === 'dashboard' && (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
          <SectionCard title="Estado del inventario" subtitle="Distribución por condición de stock">
            <div className="flex items-center gap-4">
              <div className="w-[190px] h-[190px] relative">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={d.donut||[]} dataKey="value" nameKey="name" innerRadius={62} outerRadius={86} paddingAngle={3} stroke="none">
                      {(d.donut||[]).map((entry, idx) => <Cell key={idx} fill={entry.color} />)}
                    </Pie>
                    <Tooltip formatter={(v)=>[`${v} materiales`, 'Cantidad']} />
                  </PieChart>
                </ResponsiveContainer>
                <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                  <div className="text-2xl font-bold text-slate-900 tabular-nums">{fmtNum(totalStock,0)}</div>
                  <div className="text-[11px] text-slate-500">Unidades</div>
                </div>
              </div>
              <div className="flex-1 space-y-3">
                {(d.donut||[]).map((x,i)=> (
                  <div key={i} className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{background:x.color}}></span>
                      <span className="text-sm text-slate-600 truncate">{x.name}</span>
                    </div>
                    <div className="text-sm font-semibold text-slate-800 tabular-nums">{x.value} <span className="text-slate-400 font-normal">({totalStock?fmtNum((x.value/materials.length)*100,0):0}%)</span></div>
                  </div>
                ))}
              </div>
            </div>
          </SectionCard>

          <SectionCard title="Niveles de inventario" subtitle="Control contra punto de pedido y stock máximo">
            <div className="space-y-3">
              <LevelRow label="Materiales sobre el máximo" value={aboveMax.length} tone="blue" note="Exceso de inventario" />
              <LevelRow label="Materiales por debajo del mínimo" value={belowMin.length} tone="red" note="Requieren reposición" />
              <div className="mt-4 p-4 rounded-xl bg-slate-50 border border-slate-100 flex items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-slate-800">Niveles configurados</div>
                  <div className="text-xs text-slate-500 mt-0.5">PP/SM calculados por política ADIN (A/B/C)</div>
                </div>
                <button onClick={()=>openModal('niveles')} className="btn-secondary-soft text-xs px-3 py-2"><SlidersHorizontal size={14}/>Gestionar niveles</button>
              </div>
            </div>
          </SectionCard>

          <SectionCard title="Alertas e inconsistencias" subtitle="Eventos que requieren atención" right={<span className="pill bg-red-50 text-red-600">{(d.alerts||[]).length}</span>}>
            <div className="space-y-3">
              {(d.alerts||[]).map(a => (
                <div key={a.id} className="flex items-start gap-3 p-3 rounded-xl bg-slate-50/80 border border-slate-100">
                  <div className={cls("w-8 h-8 rounded-lg flex items-center justify-center shrink-0", a.tipo==='critico'?'bg-red-100 text-red-600':'bg-amber-100 text-amber-600')}><AlertTriangle size={15}/></div>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold text-slate-800">{a.material}</div>
                    <div className="text-xs text-slate-500 mt-0.5 leading-relaxed">{a.titulo}</div>
                  </div>
                  <span className={cls("pill", a.tipo==='critico'?'bg-red-50 text-red-600':'bg-amber-50 text-amber-600')}>{a.delta}</span>
                </div>
              ))}
              {(!d.alerts || d.alerts.length===0) && <Empty text="Sin alertas activas." />}
            </div>
          </SectionCard>
        </div>
      )}

      <div className="flex flex-wrap gap-3">
        <button onClick={()=>openModal('entrada')} className="btn-primary-role" style={{background: theme.accent}}><Plus size={16}/>Registrar entrada</button>
        <button onClick={()=>openModal('salida')} className="btn-secondary-soft"><Minus size={16}/>Registrar salida</button>
        <button onClick={()=>openModal('ajuste')} className="btn-secondary-soft"><SlidersHorizontal size={16}/>Ajuste de inventario</button>
        <button onClick={()=>openModal('ubicaciones')} className="btn-secondary-soft"><MapPin size={16}/>Gestionar ubicaciones</button>
        <button onClick={()=>openModal('consulta')} className="btn-secondary-soft"><Search size={16}/>Consultar inventario</button>
        <button onClick={async()=>{try{const r=await api.validateInventory(); flash(`Recálculo completo: ${(r.alertas_generadas||[]).length} alerta(s) nueva(s), ${(r.resueltas||[]).length} resuelta(s), ${r.validados||0} materiales validados.`); bump();}catch(e){fail(e);}}} className="btn-secondary-soft"><RefreshCw size={16}/>Recalcular alertas</button>
        <button onClick={()=>openModal('carga')} className="btn-secondary-soft"><Upload size={16}/>Carga inteligente</button>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        {showMov && (
          <SectionCard title="Movimientos recientes" subtitle="Entradas, salidas y ajustes registrados">
            <div className="overflow-auto -mx-1">
              <table className="min-w-full">
                <thead><tr className="text-left">{['Fecha y hora','Material','Tipo','Cantidad','Ubicación','Responsable'].map(h=><th key={h} className="th-soft">{h}</th>)}</tr></thead>
                <tbody>
                  {movements.slice(0,8).map((m,i)=>(
                    <tr key={i} className="hover:bg-slate-50/70">
                      <td className="td-soft text-slate-500 whitespace-nowrap">{fmtDate(m.fecha)}</td>
                      <td className="td-soft font-medium text-slate-800">{m.material}</td>
                      <td className="td-soft"><Pill tone={m.tipo==='Entrada'?'green':m.tipo==='Salida'?'red':m.tipo==='Reserva'?'amber':'blue'}>{m.tipo}</Pill></td>
                      <td className="td-soft tabular-nums font-medium">{fmtNum(m.cantidad,0)}</td>
                      <td className="td-soft text-slate-500">{m.ubicacion}</td>
                      <td className="td-soft text-slate-500">{m.responsable}</td>
                    </tr>
                  ))}
                  {movements.length===0 && <tr><td colSpan={6}><Empty text="No hay movimientos recientes."/></td></tr>}
                </tbody>
              </table>
            </div>
          </SectionCard>
        )}

        {showPedidos && (
          <SectionCard title="Pedidos pendientes de recepción" subtitle="Órdenes de compra abiertas y en tránsito" right={<Pill tone="amber">{openOrders.length} abiertas</Pill>}>
            <div className="overflow-auto -mx-1">
              <table className="min-w-full">
                <thead><tr>{['OC / Material','Cantidad','Fecha prom.','Estado','Acción'].map(h=><th key={h} className="th-soft">{h}</th>)}</tr></thead>
                <tbody>
                  {filteredOrders.slice(0,6).map(o => (
                    <tr key={o.id_oc} className="hover:bg-slate-50/70">
                      <td className="td-soft"><div className="font-medium text-slate-800">{o.id_oc}</div><div className="text-xs text-slate-500">{o.id_material} · {o.descripcion||''}</div></td>
                      <td className="td-soft tabular-nums font-medium">{fmtNum(o.cantidad_ordenada,0)} <span className="text-slate-400 font-normal">{o.unidad||''}</span></td>
                      <td className="td-soft text-slate-500 whitespace-nowrap">{String(o.fecha_prometida||'-').slice(0,10)}</td>
                      <td className="td-soft"><Pill tone={o.estado==='Abierta'?'amber':'green'}>{o.estado}</Pill></td>
                      <td className="td-soft">{o.estado==='Abierta' ? <button onClick={()=>openModal('receive',{order:o})} className="text-xs font-semibold px-3 py-1.5 rounded-lg text-white" style={{background:theme.accent}}>Recibir</button> : <span className="text-xs text-slate-400">Recibida</span>}</td>
                    </tr>
                  ))}
                  {filteredOrders.length===0 && <tr><td colSpan={5}><Empty text="No hay pedidos abiertos."/></td></tr>}
                </tbody>
              </table>
            </div>
            <div className="mt-4 pt-4 border-t border-slate-100">
              <div className="text-sm font-semibold text-slate-800 mb-3">Ubicaciones de materiales</div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {(d.ubicaciones||[]).map((u,i)=>(
                  <div key={i} className="p-3 rounded-xl bg-slate-50 border border-slate-100">
                    <div className="flex items-center gap-2 text-sm font-semibold text-slate-800"><MapPin size={14} style={{color:theme.accent}}/>{u.zona.split('—')[0].trim()}</div>
                    <div className="text-xs text-slate-500 mt-1">{u.items} materiales</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">{u.detalle}</div>
                  </div>
                ))}
              </div>
            </div>
          </SectionCard>
        )}
      </div>

      {activeNav === 'inventario' && <InventoryTable materials={materials} search={globalSearch} theme={theme} openModal={openModal} />}
      {activeNav === 'alertas' && <AlertsPanel materials={materials} dashboard={dashboard} theme={theme} bump={bump} fail={fail} />}
    </div>
  );
}

function LevelRow({ label, value, tone, note }) {
  const color = tone==='red' ? 'text-red-600 bg-red-50' : tone==='blue' ? 'text-blue-600 bg-blue-50' : 'text-emerald-600 bg-emerald-50';
  const bar = tone==='red' ? '#EF4444' : tone==='blue' ? '#3B82F6' : '#10B981';
  return (
    <div className="p-3 rounded-xl border border-slate-100">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-sm font-medium text-slate-800">{label}</div>
          <div className="text-xs text-slate-500">{note}</div>
        </div>
        <span className={cls("pill", color)}>{value}</span>
      </div>
      <div className="mt-2 h-1.5 bg-slate-100 rounded-full overflow-hidden"><div className="h-full rounded-full" style={{width:`${Math.min(100, value*5)}%`, background:bar}} /></div>
    </div>
  );
}

function InventoryTable({ materials, search, theme, openModal }) {
  const [q, setQ] = useState("");
  const [clase, setClase] = useState("");
  const query = (search || q).toLowerCase().trim();
  const rows = materials.filter(m => (!clase || m.clase===clase) && (!query || [m.id_material,m.descripcion,m.id_equipo,m.tipo_equipo,m.familia].some(v=>String(v||'').toLowerCase().includes(query))));
  return (
    <SectionCard title="Inventario de materiales" subtitle={`${rows.length} materiales visibles`} right={<div className="w-72"><input className="input-soft" placeholder="Filtrar inventario..." value={q} onChange={e=>setQ(e.target.value)} /></div>}>
      <div className="mb-3"><FilterChips accent={theme.accent} value={clase} onChange={setClase} items={[{value:"",label:"Todas las clases"},{value:"A",label:"A"},{value:"B",label:"B"},{value:"C",label:"C"},{value:"D",label:"D"},{value:"E",label:"E"}]} /></div>
      <div className="overflow-auto -mx-1 max-h-[560px]">
        <table className="min-w-full">
          <thead><tr>{['Material','Clase','Equipo','Stock físico','Reservado','Stock libre','Posición neta','PP / SM','Estado'].map(h=><th key={h} className="th-soft">{h}</th>)}</tr></thead>
          <tbody>
            {rows.slice(0,120).map(m => {
              const status = !['A','B','C'].includes(m.clase) ? {l:'Planificado',t:'blue'} : m.posicion_neta < m.pp_operativo ? {l:'Bajo mínimo',t:'amber'} : (m.sm_vigente>0 && m.stock_fisico>m.sm_vigente) ? {l:'Sobre máximo',t:'blue'} : {l:'Óptimo',t:'green'};
              return (
                <tr key={m.id_material} className="hover:bg-slate-50/70">
                  <td className="td-soft"><button onClick={()=>openModal && openModal('detalle',{id:m.id_material})} className="font-medium text-slate-800 hover:underline text-left">{m.id_material}</button><div className="text-xs text-slate-500 max-w-[260px] truncate">{m.descripcion}</div></td>
                  <td className="td-soft"><Pill tone={claseTone(m.clase)}>{m.clase}</Pill></td>
                  <td className="td-soft text-slate-500 text-xs">{m.id_equipo}<div className="text-slate-400">{m.tipo_equipo}</div></td>
                  <td className="td-soft tabular-nums">{fmtNum(m.stock_fisico,0)} <span className="text-slate-400 text-xs">{m.unidad}</span></td>
                  <td className="td-soft tabular-nums">{fmtNum(m.reservado_ot,0)}</td>
                  <td className="td-soft tabular-nums font-semibold">{fmtNum(m.stock_libre,0)}</td>
                  <td className="td-soft tabular-nums">{fmtNum(m.posicion_neta,0)}</td>
                  <td className="td-soft tabular-nums text-slate-500">{m.pp_operativo||'-'} / {m.sm_vigente||'-'}</td>
                  <td className="td-soft"><Pill tone={status.t}>{status.l}</Pill></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </SectionCard>
  );
}

function AlertsPanel({ materials, dashboard, theme, bump, fail }) {
  const risky = materials.filter(m => (m.clase==='A'||m.clase==='B'||m.clase==='C') && m.posicion_neta <= m.pp_operativo)
    .sort((a,b)=>a.posicion_neta-a.pp_operativo - (b.posicion_neta-b.pp_operativo));
  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
      <SectionCard title="Alertas e inconsistencias" subtitle="Condiciones detectadas por el motor">
        <div className="space-y-3">
          {(dashboard?.alerts||[]).map(a => (
            <div key={a.id} className="flex items-start gap-3 p-4 rounded-xl border border-slate-100 bg-slate-50/60">
              <div className={cls("w-9 h-9 rounded-lg flex items-center justify-center shrink-0", a.tipo==='critico'?'bg-red-100 text-red-600':'bg-amber-100 text-amber-600')}><AlertTriangle size={16}/></div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2"><span className="font-semibold text-slate-800">{a.material}</span><Pill tone={a.tipo==='critico'?'red':'amber'}>{a.delta}</Pill></div>
                <div className="text-sm text-slate-600 mt-0.5">{a.titulo}</div>
                <div className="text-xs text-slate-500 mt-1">{a.detalle}</div>
                {a.persistente && <div className="text-[11px] text-slate-400 mt-1">Alerta generada por movimiento de inventario · {a.alert_id}</div>}
              </div>
              {a.persistente && <button onClick={async()=>{try{await api.resolveAlert(a.alert_id,{usuario:'Sara Angarita'}); bump && bump();}catch(e){fail && fail(e);}}} className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-slate-600 hover:bg-slate-50 shrink-0">Resolver</button>}
            </div>
          ))}
        </div>
      </SectionCard>
      <SectionCard title="Materiales bajo punto de pedido" subtitle="A/B/C con posición neta <= PP">
        <div className="overflow-auto max-h-[420px]">
          <table className="min-w-full">
            <thead><tr>{['Material','Clase','Posición','PP','Déficit','Nivel'].map(h=><th key={h} className="th-soft">{h}</th>)}</tr></thead>
            <tbody>
              {risky.map(m => (
                <tr key={m.id_material} className="hover:bg-slate-50/70">
                  <td className="td-soft"><div className="font-medium">{m.id_material}</div><div className="text-xs text-slate-500 truncate max-w-[220px]">{m.descripcion}</div></td>
                  <td className="td-soft"><Pill tone={claseTone(m.clase)}>{m.clase}</Pill></td>
                  <td className="td-soft tabular-nums">{fmtNum(m.posicion_neta,0)}</td>
                  <td className="td-soft tabular-nums">{fmtNum(m.pp_operativo,0)}</td>
                  <td className="td-soft tabular-nums text-red-600 font-semibold">{fmtNum(m.posicion_neta-m.pp_operativo,0)}</td>
                  <td className="td-soft"><Pill tone={critTone(m.nivel_criticidad)}>{String(m.nivel_criticidad).split(' - ')[1]||m.nivel_criticidad}</Pill></td>
                </tr>
              ))}
              {risky.length===0 && <tr><td colSpan={6}><Empty text="No hay materiales bajo PP."/></td></tr>}
            </tbody>
          </table>
        </div>
      </SectionCard>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                             MANTENIMIENTO VIEW                             */
/* -------------------------------------------------------------------------- */
function MantenimientoView(ctx) {
  const { kpis, materials, plans, reservations, dashboard, globalSearch, theme, openModal, activeNav } = ctx;
  const search = globalSearch.trim().toLowerCase();
  const planesPend = plans.filter(p => String(p.estado).toLowerCase()==='pendiente');
  const planesDeficit = planesPend.filter(p => p.tiene_deficit);
  const activos = [...new Set(materials.map(m=>m.id_equipo).filter(Boolean))].length;
  const disponibilidad = (()=>{
    const ab = materials.filter(m=>m.clase==='A'||m.clase==='B');
    if(!ab.length) return 0;
    return (ab.filter(m=>m.stock_libre>0).length/ab.length)*100;
  })();
  const solicitudes = reservations.map(r => ({
    ...r,
    estadoSolicitud: r.estado==='reservado' ? 'Pendiente' : r.estado==='despachado' ? 'Aprobada' : r.estado==='cerrado' ? 'Entregada' : 'En revisión'
  }));
  const filteredPlans = planesPend.filter(p => !search || [p.id_plan,p.id_material,p.descripcion,p.tipo_plan,p.id_equipo].some(v=>String(v||'').toLowerCase().includes(search)));
  const filteredSols = solicitudes.filter(s => !search || [s.id_material,s.descripcion,s.ot,s.estadoSolicitud].some(v=>String(v||'').toLowerCase().includes(search)));

  const proximos = [...planesDeficit].sort((a,b)=>String(a.fecha_programada).localeCompare(String(b.fecha_programada))).slice(0,4).map(p=>{
    const m = materials.find(x=>x.id_material===p.id_material);
    const cobertura = (Number(m?.stock_fisico||0) >= Number(p.cantidad_planificada||0));
    return { ...p, stock: m?.stock_fisico||0, unidad: m?.unidad||'und', cobertura, criticidad: p.clase==='E'?'Crítico':p.clase==='D'?'Alto':'Medio' };
  });

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        <KpiCard icon={ClipboardList} accent={theme.accent} label="Mantenimientos programados" value={fmtNum(planesPend.length,0)} sub="planes pendientes (dic 2026 – may 2027)" pill="Activos" pillTone="green" />
        <KpiCard icon={Factory} accent="#0EA5E9" label="Equipos en operación" value={fmtNum(activos,0)} sub="activos con repuestos asociados" pill={`${fmtNum(disponibilidad,1)}% disp.`} pillTone="blue" />
        <KpiCard icon={Package} accent="#8B5CF6" label="Solicitudes de materiales" value={fmtNum(solicitudes.filter(s=>s.estadoSolicitud==='Pendiente'||s.estadoSolicitud==='Aprobada').length,0)} sub="solicitudes abiertas / en curso" pill="En gestión" pillTone="purple" />
        <KpiCard icon={AlertTriangle} accent="#EF4444" label="Mantenimientos en riesgo" value={fmtNum(planesDeficit.length,0)} sub="planes con déficit de inventario" pill="Requieren atención" pillTone="red" />
      </div>

      {(activeNav==='dashboard' || activeNav==='planes') && (
        <div className="grid grid-cols-1 xl:grid-cols-[1.7fr_1fr] gap-5">
          <SectionCard title="Mantenimientos programados" subtitle="Cruce de planes con disponibilidad de repuestos">
            <div className="overflow-auto -mx-1">
              <table className="min-w-full">
                <thead><tr>{['Plan / Material','Equipo / Área','Tipo','Fecha','Criticidad','Estado'].map(h=><th key={h} className="th-soft">{h}</th>)}</tr></thead>
                <tbody>
                  {filteredPlans.slice(0,8).map(p => {
                    const crit = p.clase==='E' || (p.score_criticidad>=60) ? 'Crítico' : p.clase==='D' || (p.score_criticidad>=48) ? 'Alto' : 'Medio';
                    const estado = p.tiene_deficit ? 'En riesgo' : 'Planificado';
                    return (
                      <tr key={p.id_plan} className="hover:bg-slate-50/70">
                        <td className="td-soft"><div className="font-medium text-slate-800">{p.id_plan} · {p.id_material}</div><div className="text-xs text-slate-500 truncate max-w-[260px]">{p.descripcion}</div></td>
                        <td className="td-soft text-slate-600 text-xs">{p.id_equipo || '-'}<div className="text-slate-400">{materials.find(m=>m.id_material===p.id_material)?.tipo_equipo||''}</div></td>
                        <td className="td-soft text-slate-600">{p.tipo_plan}</td>
                        <td className="td-soft text-slate-500 whitespace-nowrap">{String(p.fecha_programada||'').slice(0,10)}</td>
                        <td className="td-soft"><Pill tone={crit==='Crítico'?'red':crit==='Alto'?'amber':'blue'}>{crit}</Pill></td>
                        <td className="td-soft"><Pill tone={estado==='En riesgo'?'amber':'green'}>{estado}</Pill></td>
                      </tr>
                    );
                  })}
                  {filteredPlans.length===0 && <tr><td colSpan={6}><Empty text="No hay planes pendientes."/></td></tr>}
                </tbody>
              </table>
            </div>
          </SectionCard>

          <SectionCard title="Alertas y riesgos" subtitle="Faltantes que impactan el plan" right={<span className="pill bg-red-50 text-red-600">{planesDeficit.length}</span>}>
            <div className="space-y-3">
              {proximos.map(p => (
                <div key={p.id_plan} className="p-3 rounded-xl border border-red-100 bg-red-50/40">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-slate-800">{p.id_material} · {p.descripcion}</div>
                      <div className="text-xs text-slate-500 mt-0.5">Plan {p.id_plan} · {String(p.fecha_programada).slice(0,10)}</div>
                    </div>
                    <Pill tone="red">Déficit</Pill>
                  </div>
                  <div className="mt-2 text-xs text-slate-600">Requiere <span className="font-semibold tabular-nums">{fmtNum(p.cantidad_planificada,0)}</span> {p.unidad} · disponible neto <span className="font-semibold tabular-nums">{fmtNum(p.disponible_neto,0)}</span> · faltan <span className="font-semibold text-red-600 tabular-nums">{fmtNum(p.faltante_neto,0)}</span></div>
                </div>
              ))}
              {proximos.length===0 && <Empty text="No hay planes en riesgo por déficit." />}
            </div>
          </SectionCard>
        </div>
      )}

      {(activeNav==='dashboard' || activeNav==='solicitudes' || activeNav==='alertas') && (
        <div className="grid grid-cols-1 xl:grid-cols-[1.7fr_1fr] gap-5">
          <SectionCard title="Solicitudes de materiales" subtitle="Repuestos requeridos para órdenes de trabajo">
            <div className="overflow-auto -mx-1">
              <table className="min-w-full">
                <thead><tr>{['Solicitud / OT','Material','Cantidad','Fecha','Estado'].map(h=><th key={h} className="th-soft">{h}</th>)}</tr></thead>
                <tbody>
                  {filteredSols.slice(0,7).map(s => (
                    <tr key={s.id} className="hover:bg-slate-50/70">
                      <td className="td-soft"><div className="font-medium text-slate-800">{s.ot}</div><div className="text-xs text-slate-500">{s.id}</div></td>
                      <td className="td-soft"><div className="text-slate-800">{s.id_material}</div><div className="text-xs text-slate-500 truncate max-w-[240px]">{s.descripcion}</div></td>
                      <td className="td-soft tabular-nums font-medium">{fmtNum(s.cantidad,0)} <span className="text-slate-400 font-normal">{s.unidad||''}</span></td>
                      <td className="td-soft text-slate-500 whitespace-nowrap">{String(s.fecha_reserva||'').slice(0,10)}</td>
                      <td className="td-soft"><Pill tone={s.estadoSolicitud==='Entregada'?'green':s.estadoSolicitud==='Aprobada'?'blue':s.estadoSolicitud==='Pendiente'?'amber':'purple'}>{s.estadoSolicitud}</Pill></td>
                    </tr>
                  ))}
                  {filteredSols.length===0 && <tr><td colSpan={5}><Empty text="No hay solicitudes registradas. Usa “Solicitar repuestos”." /></td></tr>}
                </tbody>
              </table>
            </div>
          </SectionCard>

          <SectionCard title="Repuestos necesarios próximos" subtitle="Cobertura para los próximos planes">
            <div className="space-y-3">
              {proximos.map((p,i) => (
                <div key={i} className="p-3 rounded-xl border border-slate-100 bg-white flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-slate-800">{p.id_material} · {p.descripcion}</span>
                    </div>
                    <div className="text-xs text-slate-500 mt-1">Stock: <span className="tabular-nums font-medium text-slate-700">{fmtNum(p.stock,0)} {p.unidad}</span> · Req.: <span className="tabular-nums font-medium text-slate-700">{fmtNum(p.cantidad_planificada,0)}</span></div>
                    <div className="text-[11px] text-slate-400 mt-0.5">Plan {p.id_plan} · {String(p.fecha_programada).slice(0,10)}</div>
                  </div>
                  <Pill tone={p.criticidad==='Crítico'?'red':p.criticidad==='Alto'?'amber':'blue'}>{p.criticidad}</Pill>
                </div>
              ))}
              {proximos.length===0 && <Empty text="Sin repuestos críticos próximos." />}
            </div>
          </SectionCard>
        </div>
      )}

      <div className="flex flex-wrap gap-3">
        <button onClick={()=>openModal('mantenimiento')} className="btn-primary-role" style={{background:theme.accent}}><Plus size={16}/>Registrar mantenimiento</button>
        <button onClick={()=>openModal('solicitar')} className="btn-secondary-soft"><Package size={16}/>Solicitar repuestos</button>
        <button onClick={()=>openModal('consulta')} className="btn-secondary-soft"><Search size={16}/>Consultar inventario</button>
        <button onClick={()=>openModal('reporte')} className="btn-secondary-soft"><FileDown size={16}/>Generar reporte</button>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                             PLANIFICADOR VIEW                              */
/* -------------------------------------------------------------------------- */
function PlanificadorView(ctx) {
  const { kpis, dashboard, materials, recs, corr, backtest, theme, openModal, globalSearch, weights, setWeights, horizon, setHorizon, budgetMcop, setBudgetMcop, activeNav } = ctx;
  const [clase, setClase] = useState("");
  const [nivel, setNivel] = useState("");
  const [familia, setFamilia] = useState("");
  const [q, setQ] = useState("");
  const search = (globalSearch || q).toLowerCase().trim();
  const d = dashboard || {};
  const familias = [...new Set(recs.map(r=>r.familia).filter(Boolean))].sort();
  const rows = recs.filter(r => (!clase || r.clase===clase) && (!familia || r.familia===familia) && (!nivel || String(r.nivel_criticidad).startsWith(nivel)) && (!search || [r.id_material,r.descripcion,r.id_equipo,r.tipo_equipo].some(v=>String(v||'').toLowerCase().includes(search))));

  const top = [...recs].sort((a,b)=>b.score_criticidad-a.score_criticidad).slice(0,10);
  const maxScore = Math.max(1, ...top.map(t=>t.score_criticidad||0));

  const corrPairs = (corr?.top || []).slice(0,6);
  const findCorr = (a,b) => (corr?.top||[]).find(p => (p.a===a&&p.b===b)||(p.a===b&&p.b===a));
  const cDemCrit = findCorr('demora_efectiva_dias','score_criticidad');
  const cCompCons = findCorr('unidades_compradas_60m','consumo_60m');

  const totalSugerido = recs.filter(r=>r.cantidad_sugerida>0).reduce((s,r)=>s+(Number(r.costo_total_sugerido)||0),0);
  const selectedValue = (()=>{
    // rough: items with sugerencia and within budget by score*prob
    const candidates = recs.filter(r=>r.cantidad_sugerida>0).map(r=>({ ...r, value:(Number(r.score_criticidad)||0)*(Number(r.prob_quiebre_pct)||0)/100, cost:Number(r.costo_total_sugerido)||0 })).sort((a,b)=>b.value-a.value);
    let used=0; const picked=[];
    for(const c of candidates){ if(used+c.cost <= budgetMcop*1000000){ picked.push(c); used+=c.cost; } }
    return {count:picked.length, cost:used};
  })();

  const weightSum = weights.w_utilidad + weights.w_demora + weights.w_precio + weights.w_riesgo;
  const setW = (k,v) => setWeights(prev => ({...prev, [k]: Number(v)}));

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        <KpiCard icon={Package} accent={theme.accent} label="Valor inventario total" value={moneyFullM(kpis?.valor_inventario_mcop||0)} sub="valorizado a costo unitario COP" pill="Inventario" pillTone="green" />
        <KpiCard icon={CheckCircle2} accent="#0EA5E9" label="Nivel de servicio global" value={`${fmtNum(d.nivelServicioPct ?? 91.8,1)}%`} sub="demanda atendida (60 meses)" pill="Servicio" pillTone="blue" />
        <KpiCard icon={ClipboardList} accent="#F59E0B" label="Órdenes sugeridas al corte" value={fmtNum(d.sugABC||0,0)} sub={`códigos A/B/C + ${fmtNum(d.planesDeficitCount||0,0)} planes D/E`} pill="Acción" pillTone="amber" />
        <KpiCard icon={TrendingDown} accent="#EF4444" label="Capital inmovilizado sin uso 60m" value={moneyFullM(d.capitalInmovilizadoMcop||0)} sub={`${fmtNum(d.inmovilCount||0,0)} códigos A/B sin demanda observada`} pill="Oportunidad" pillTone="red" />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[1.8fr_1fr] gap-5">
        <SectionCard title="Cola de prioridad multivariable" subtitle="Ordenada por Score de Criticidad (0–100). Incluye qué pedir, cuánto y por qué." right={<button onClick={()=>openModal('export')} className="btn-secondary-soft text-xs px-3 py-2"><FileDown size={14}/>Exportar CSV</button>}>
          <div className="flex flex-wrap gap-3 mb-4 items-end">
            <div className="w-56">
              <input className="input-soft" placeholder="Buscar material..." value={q} onChange={e=>setQ(e.target.value)} />
            </div>
            <FilterChips accent={theme.accent} value={clase} onChange={setClase} items={[{value:"",label:"Todas"},{value:"A",label:"Clase A"},{value:"B",label:"Clase B"},{value:"C",label:"Clase C"},{value:"D",label:"Clase D"},{value:"E",label:"Clase E"}]} />
            <FilterChips accent={theme.accent} value={nivel} onChange={setNivel} items={[{value:"",label:"Todo nivel"},{value:"1",label:"Crítico"},{value:"2",label:"Alto"},{value:"3",label:"Medio"},{value:"4",label:"Bajo"}]} />
            <select className="input-soft w-44" value={familia} onChange={e=>setFamilia(e.target.value)}>
              <option value="">Todas las familias</option>
              {familias.map(f => <option key={f} value={f}>{f}</option>)}
            </select>
          </div>
          <div className="overflow-auto -mx-1 max-h-[460px]">
            <table className="min-w-full">
              <thead><tr>{['#','Material','Índice utilidad','Demora efectiva','Precio','Posición inv.','PP / SM','Cant. sugerida','Score','Acción'].map(h=><th key={h} className="th-soft">{h}</th>)}</tr></thead>
              <tbody>
                {rows.slice(0,60).map((r, idx) => (
                  <tr key={r.id_material} className="hover:bg-slate-50/70">
                    <td className="td-soft tabular-nums text-slate-400">{idx+1}</td>
                    <td className="td-soft"><div className="flex items-center gap-2"><button onClick={()=>openModal('detalle',{id:r.id_material})} className="font-semibold text-slate-800 hover:underline" title="Ver detalle">{r.id_material}</button><Pill tone={claseTone(r.clase)}>{r.clase}</Pill>{r.requiere_validacion_tecnica && <Pill tone="amber">Validación humana</Pill>}</div><div className="text-xs text-slate-500 truncate max-w-[240px]">{r.descripcion}</div></td>
                    <td className="td-soft"><ScoreBar value={r.u_utilidad || r.score_criticidad*0.55} max={100} color="#10B981" /></td>
                    <td className="td-soft"><div className="tabular-nums text-sm text-slate-800">{fmtNum(r.demora_efectiva_dias ?? 0,0)} días</div><div className="text-[11px] text-slate-400">cat. {fmtNum(r.demora_catalogo_dias ?? 0,0)}d</div></td>
                    <td className="td-soft tabular-nums text-slate-700">{fmtCOP(r.costo_unitario_cop||0)}</td>
                    <td className="td-soft tabular-nums"><span className={cls((r.posicion_neta||0) <= (r.pp_operativo||0) && (r.clase==='A'||r.clase==='B'||r.clase==='C') ? 'text-red-600 font-semibold':'text-slate-700')}>{fmtNum(r.posicion_neta||0,0)}</span></td>
                    <td className="td-soft tabular-nums text-slate-500">{r.pp_operativo||'-'} / {r.sm_vigente||'-'}</td>
                    <td className="td-soft">{r.cantidad_sugerida>0 ? <span className="tabular-nums font-semibold text-slate-800">{fmtNum(r.cantidad_sugerida,0)} <span className="text-slate-400 font-normal">{r.unidad}</span></span> : <span className="text-slate-400">—</span>}</td>
                    <td className="td-soft"><div className="flex items-center gap-2"><span className="tabular-nums font-bold text-slate-800">{fmtNum(r.score_criticidad,2)}</span><Pill tone={critTone(r.nivel_criticidad)}>{String(r.nivel_criticidad).split(' - ')[1]||'—'}</Pill></div></td>
                    <td className="td-soft">{(r.cantidad_sugerida>0 && ['A','B','C'].includes(r.clase)) ? <button onClick={()=>openModal('aprobarOC',{rec:r})} className="text-xs font-semibold px-3 py-1.5 rounded-lg text-white whitespace-nowrap" style={{background:theme.accent}}>Aprobar OC</button> : (r.cantidad_sugerida>0 ? <button onClick={()=>openModal('detalle',{id:r.id_material})} className="text-xs font-semibold px-3 py-1.5 rounded-lg whitespace-nowrap bg-slate-100 text-slate-700 hover:bg-slate-200">Revisar plan</button> : <span className="text-xs text-slate-400">Sin acción</span>)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SectionCard>

        <SectionCard title="Simulador ADIN" subtitle="Ajusta pesos y horizonte para recalcular en tiempo real.">
          <div className="space-y-4">
            <div className="flex gap-2">
              <button onClick={()=>setHorizon(null)} className={cls("flex-1 py-2.5 rounded-xl text-sm font-semibold border transition-all", horizon==null ? "text-white border-transparent" : "bg-white text-slate-600 border-slate-200")}
                style={horizon==null?{background:theme.accent}:{}}>Parámetros</button>
              {[1,2].map(y => (
                <button key={y} onClick={()=>setHorizon(y)} className={cls("flex-1 py-2.5 rounded-xl text-sm font-semibold border transition-all", horizon===y ? "text-white border-transparent" : "bg-white text-slate-600 border-slate-200")}
                  style={horizon===y?{background:theme.accent}:{}}>{y} año{y>1?'s':''}</button>
              ))}
            </div>
            <div className="text-[11px] text-slate-400">“Parámetros” usa el horizonte de la hoja Parametros por material (1 o 2 años).</div>
            <WeightSlider label="Utilidad operativa" value={weights.w_utilidad} onChange={v=>setW('w_utilidad',v)} color="#10B981" hint="Impacto en operación y seguridad" />
            <WeightSlider label="Demora efectiva" value={weights.w_demora} onChange={v=>setW('w_demora',v)} color="#F59E0B" hint="Lead time catálogo + retraso real" />
            <WeightSlider label="Precio unitario" value={weights.w_precio} onChange={v=>setW('w_precio',v)} color="#3B82F6" hint="Impacto financiero por unidad" />
            <WeightSlider label="Riesgo de stock" value={weights.w_riesgo} onChange={v=>setW('w_riesgo',v)} color="#EF4444" hint="Faltantes, déficit y quiebre" />
            <div className="text-[11px] text-slate-400">Suma de pesos: <span className={cls("font-semibold tabular-nums", Math.abs(weightSum-1)<0.02?'text-emerald-600':'text-amber-600')}>{fmtNum(weightSum*100,0)}%</span> (se normaliza automáticamente)</div>
            <div className="pt-3 border-t border-slate-100">
              <label className="label-soft">Presupuesto máximo (M COP)</label>
              <input type="range" min="50" max="2000" step="10" value={budgetMcop} onChange={e=>setBudgetMcop(Number(e.target.value))} className="w-full" style={{accentColor:theme.accent}} />
              <div className="flex justify-between text-xs text-slate-500 mt-1"><span>$50M</span><span className="font-semibold text-slate-800 tabular-nums">{moneyFullM(budgetMcop)}</span><span>$2000M</span></div>
            </div>
            <div className="grid grid-cols-2 gap-3 pt-2">
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-100">
                <div className="text-[11px] text-slate-500">Capital sugerido (total)</div>
                <div className="text-lg font-bold text-slate-900 tabular-nums mt-1">{moneyM(totalSugerido)}</div>
              </div>
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-100">
                <div className="text-[11px] text-emerald-700">Seleccionado por mochila</div>
                <div className="text-lg font-bold text-emerald-800 tabular-nums mt-1">{moneyM(selectedValue.cost)}</div>
                <div className="text-[11px] text-emerald-700">{selectedValue.count} órdenes</div>
              </div>
            </div>
          </div>
        </SectionCard>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[1.2fr_1fr] gap-5">
        <SectionCard title="Top materiales por criticidad" subtitle="Comparativa visual del score (0–100) para priorización rápida">
          <div className="h-[300px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={top.map(t=>({name:t.id_material, score:+Number(t.score_criticidad||0).toFixed(2), sugerido:t.cantidad_sugerida>0?'Con acción':'Monitoreo'}))} layout="vertical" margin={{left:10,right:20,top:5,bottom:5}}>
                <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#EEF2F7" />
                <XAxis type="number" domain={[0, 100]} tick={{fontSize:12, fill:'#64748B'}} />
                <YAxis type="category" dataKey="name" width={72} tick={{fontSize:12, fill:'#334155'}} />
                <Tooltip cursor={{fill:'#F8FAFC'}} formatter={(v)=>[v,'Score']} />
                <Bar dataKey="score" radius={[0,8,8,0]} fill={theme.accent} barSize={18} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </SectionCard>

        <SectionCard title="Matriz de correlación (hallazgos clave)" subtitle="Relaciones estadísticas calculadas sobre los 100 materiales">
          <div className="space-y-3">
            <CorrCard label="Demora efectiva vs. Criticidad" value={cDemCrit ? cDemCrit.r : 0.842} note="A mayor demora efectiva, mayor riesgo operativo." good />
            <CorrCard label="Comprado vs. Consumo (60m)" value={cCompCons ? cCompCons.r : 0.989} note="Alta coherencia entre compra histórica y consumo real." good />
            {corrPairs.filter(p=>!( (p.a==='demora_efectiva_dias'&&p.b==='score_criticidad')||(p.b==='demora_efectiva_dias'&&p.a==='score_criticidad') || (p.a==='unidades_compradas_60m'&&p.b==='consumo_60m')||(p.b==='unidades_compradas_60m'&&p.a==='consumo_60m'))).slice(0,3).map((p,i)=>(
              <CorrCard key={i} label={`${prettyVar(p.a)} vs. ${prettyVar(p.b)}`} value={p.r} note={p.interpretacion || 'Correlación observada en el histórico.'} good={Math.abs(p.r)>=0.5} />
            ))}
          </div>
          <div className="mt-4 p-3 rounded-xl bg-slate-50 border border-slate-100 text-xs text-slate-500 flex gap-2">
            <Info size={14} className="shrink-0 mt-0.5" />
            <span>Modelo estadístico explicable: Pearson + SBA/TSB + Bootstrap (Willemain). Sin caja negra.</span>
          </div>
        </SectionCard>
      </div>

      <BacktestSection backtest={backtest} theme={theme} />
    </div>
  );
}

function BacktestSection({ backtest, theme }) {
  const agg = backtest?.aggregate || {};
  const details = (backtest?.details || []).slice().sort((a,b)=>(Number(b.mejora_pct)||0)-(Number(a.mejora_pct)||0));
  const mejora = Number(agg.mejora_pct);
  const fmtOrDash = (v, dec=2) => (v == null ? "n/a" : fmtNum(v, dec));
  return (
    <SectionCard title="Validación de pronóstico (backtest sin fuga)" subtitle="Desarrollo dic-2021 a nov-2025 · Prueba dic-2025 a nov-2026 · Objetivo: demanda mensual · Referencia: promedio últimos 12 meses del train">
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 mb-4">
        {[{l:"Materiales evaluados",v:fmtNum(agg.materials||0,0),s:"con historia suficiente (train ≥12m)"},{l:"MAE referencia / IA",v:`${fmtOrDash(agg.mae_referencia)} / ${fmtOrDash(agg.mae_ia)}`,s:"error absoluto mensual (unidades)"},{l:"WAPE referencia / IA",v:`${fmtOrDash(agg.wape_referencia,1)}% / ${fmtOrDash(agg.wape_ia,1)}%`,s:"n/a si la demanda de prueba es cero"},{l:"Mejora MAE vs referencia",v:agg.mejora_pct==null?"n/a":`${fmtNum(mejora,1)}%`,s:`${agg.mejores||0} mejores · ${agg.peores||0} peores`}].map(x=>(
          <div key={x.l} className="p-3 rounded-xl bg-slate-50 border border-slate-100"><div className="text-[11px] text-slate-500">{x.l}</div><div className="text-lg font-bold text-slate-900 tabular-nums mt-1">{x.v}</div><div className="text-[11px] text-slate-400">{x.s}</div></div>
        ))}
      </div>
      <div className={cls("p-3 rounded-xl border text-sm flex gap-2 mb-4", mejora>=0 ? "bg-emerald-50 border-emerald-100 text-emerald-800" : "bg-amber-50 border-amber-200 text-amber-800")}>
        <Info size={16} className="shrink-0 mt-0.5" />
        <span>{mejora>=0
          ? "Con estos datos, el método SBA/TSB mejora el MAE frente a la referencia en el periodo de prueba. Aun así, es una estimación sobre datos sintéticos, no un ahorro observado."
          : "Con estos datos NO se puede afirmar que SBA/TSB supere a la referencia (promedio 12m): su MAE de prueba es mayor. Se conserva la referencia como línea base honesta y el pronóstico IA se usa solo como apoyo explicable, no como mejora demostrada."}</span>
      </div>
      <div className="overflow-auto max-h-[300px]">
        <table className="min-w-full">
          <thead><tr>{['Material','Clase','Método IA','MAE ref.','MAE IA','WAPE ref.','WAPE IA','Mejora %'].map(h=><th key={h} className="th-soft">{h}</th>)}</tr></thead>
          <tbody>
            {details.slice(0,15).map(x => (
              <tr key={x.id_material} className="hover:bg-slate-50/70">
                <td className="td-soft font-medium">{x.id_material}</td>
                <td className="td-soft"><Pill tone={claseTone(x.clase)}>{x.clase}</Pill></td>
                <td className="td-soft text-slate-500">{x.metodo||'-'}</td>
                <td className="td-soft tabular-nums">{fmtOrDash(x.mae_referencia)}</td>
                <td className="td-soft tabular-nums">{fmtOrDash(x.mae_ia)}</td>
                <td className="td-soft tabular-nums">{x.wape_referencia==null?"n/a":`${fmtNum(x.wape_referencia,1)}%`}</td>
                <td className="td-soft tabular-nums">{x.wape_ia==null?"n/a":`${fmtNum(x.wape_ia,1)}%`}</td>
                <td className={cls("td-soft tabular-nums font-semibold", (x.mejora_pct||0)>0?"text-emerald-600":(x.mejora_pct||0)<0?"text-red-600":"text-slate-600")}>{x.mejora_pct==null?"n/a":`${fmtNum(x.mejora_pct,1)}%`}</td>
              </tr>
            ))}
            {details.length===0 && <tr><td colSpan={8}><Empty text="Sin resultados de backtest."/></td></tr>}
          </tbody>
        </table>
      </div>
      <div className="text-[11px] text-slate-400 mt-3">Sin fuga: cada pronóstico de prueba usa solo datos hasta nov-2025. No se usaron parámetros al corte 01-dic-2026 ni recepciones futuras. WAPE = Σ|error| / Σdemanda real; si Σdemanda = 0, no aplica.</div>
    </SectionCard>
  );
}

function ScoreBar({ value, max, color }) {
  const pct = Math.max(0, Math.min(100, (Number(value)||0)/max*100));
  return (
    <div className="flex items-center gap-2 min-w-[120px]">
      <div className="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden"><div className="h-full rounded-full" style={{width:`${pct}%`, background:color}} /></div>
      <span className="text-xs tabular-nums text-slate-500 w-8">{fmtNum(value,0)}</span>
    </div>
  );
}

function WeightSlider({ label, value, onChange, color, hint }) {
  return (
    <div>
      <div className="flex items-center justify-between gap-3 mb-1.5">
        <div>
          <div className="text-sm font-medium text-slate-800">{label}</div>
          <div className="text-[11px] text-slate-400">{hint}</div>
        </div>
        <span className="text-sm font-bold tabular-nums" style={{color}}>{fmtNum(value*100,0)}%</span>
      </div>
      <input type="range" min="0" max="0.8" step="0.05" value={value} onChange={e=>onChange(Number(e.target.value))} className="w-full" style={{accentColor:color}} />
    </div>
  );
}

function CorrCard({ label, value, note, good }) {
  const v = Number(value)||0;
  const pos = v >= 0;
  const pct = Math.min(100, Math.abs(v)*100);
  return (
    <div className="p-3 rounded-xl border border-slate-100">
      <div className="flex items-center justify-between gap-3">
        <div className="text-sm font-medium text-slate-800">{label}</div>
        <span className={cls("text-sm font-bold tabular-nums", Math.abs(v)>=0.5 ? 'text-emerald-600' : 'text-slate-600')}>r = {pos?'+':''}{v.toFixed(3)}</span>
      </div>
      <div className="mt-2 h-1.5 bg-slate-100 rounded-full overflow-hidden"><div className="h-full rounded-full" style={{width:`${pct}%`, background: Math.abs(v)>=0.6 ? '#10B981' : '#94A3B8'}} /></div>
      <div className="text-[11px] text-slate-500 mt-1.5">{note}</div>
    </div>
  );
}

function prettyVar(k) {
  const map = { utilidad_operativa:'Utilidad', demora_catalogo_dias:'Demora catálogo', retraso_proveedor_dias:'Retraso proveedor', demora_efectiva_dias:'Demora efectiva', costo_unitario_cop:'Precio', stock_fisico:'Stock', posicion_inventario:'Posición', unidades_compradas_60m:'Comprado 60m', consumo_60m:'Consumo 60m', faltantes_60m:'Faltantes 60m', cantidad_instalada:'Instalados', score_criticidad:'Criticidad' };
  return map[k] || k;
}

/* -------------------------------------------------------------------------- */
/*                                   MODALS                                   */
/* -------------------------------------------------------------------------- */
function ActionModal({ modal, onClose, ctx }) {
  const { type, payload } = modal;
  const { materials, orders, reservations, plans, recs, theme, bump, flash, fail, horizon, budgetMcop, weights, refreshStatus, status } = ctx;

  if (type === 'entrada') return <ModalEntrada onClose={onClose} materials={materials} theme={theme} bump={bump} flash={flash} fail={fail} />;
  if (type === 'salida') return <ModalSalida onClose={onClose} materials={materials} theme={theme} bump={bump} flash={flash} fail={fail} />;
  if (type === 'ajuste') return <ModalAjuste onClose={onClose} materials={materials} theme={theme} bump={bump} flash={flash} fail={fail} />;
  if (type === 'ubicaciones') return <ModalUbicaciones onClose={onClose} theme={theme} />;
  if (type === 'consulta') return <ModalConsulta onClose={onClose} materials={materials} orders={orders} theme={theme} />;
  if (type === 'receive') return <ModalReceive onClose={onClose} payload={payload} theme={theme} bump={bump} flash={flash} fail={fail} />;
  if (type === 'niveles') return <ModalNiveles onClose={onClose} materials={materials} theme={theme} />;
  if (type === 'mantenimiento') return <ModalMantenimiento onClose={onClose} plans={plans} materials={materials} theme={theme} flash={flash} />;
  if (type === 'solicitar') return <ModalSolicitar onClose={onClose} materials={materials} theme={theme} bump={bump} flash={flash} fail={fail} />;
  if (type === 'reporte') return <ModalReporte onClose={onClose} plans={plans} materials={materials} reservations={reservations} theme={theme} />;
  if (type === 'aprobarOC') return <ModalAprobarOC onClose={onClose} payload={payload} theme={theme} bump={bump} flash={flash} fail={fail} />;
  if (type === 'export') return <ModalExport onClose={onClose} recs={recs} theme={theme} flash={flash} />;
  if (type === 'detalle') return <ModalDetalle onClose={onClose} payload={payload} theme={theme} />;
  if (type === 'carga') return <ModalCargaInteligente onClose={onClose} theme={theme} bump={bump} flash={flash} fail={fail} refreshStatus={refreshStatus} status={status} />;
  return null;
}

function Field({label, children}) { return <div><label className="label-soft">{label}</label>{children}</div>; }
function SelectMat({ materials, value, onChange, placeholder="Seleccionar material..." }) {
  return (
    <select className="input-soft" value={value} onChange={e=>onChange(e.target.value)}>
      <option value="">{placeholder}</option>
      {materials.map(m => <option key={m.id_material} value={m.id_material}>{m.id_material} — {m.descripcion}</option>)}
    </select>
  );
}

function ModalEntrada({ onClose, materials, theme, bump, flash, fail }) {
  const [form, setForm] = useState({ id_material:'', cantidad:'', oc:'', nota:'' });
  const set = (k,v)=>setForm(f=>({...f,[k]:v}));
  const submit = async (e) => {
    e.preventDefault();
    try {
      // register as a purchase-order receipt-like quick entry (creates OC received + receipt) to affect live stock
      const id_oc = form.oc || `OC-MAN-${Date.now().toString().slice(-6)}`;
      const mat = materials.find(m=>m.id_material===form.id_material);
      const created = await api.createPO({ id_oc, id_material: form.id_material, cantidad: Number(form.cantidad), proveedor: mat?.id_proveedor||'N/A', origen_compra:'Entrada manual bodega', precio_unitario_cop: mat?.costo_unitario_cop||0, fecha_prometida: new Date().toISOString().slice(0,10) });
      const rr = await api.receivePO(created.id_oc || id_oc, { cantidad: Number(form.cantidad), usuario:'bodega', notas: form.nota || 'Entrada manual registrada desde UI' });
      const nA = (rr.alertas_generadas||[]).length, nR = (rr.alertas_resueltas||[]).length;
      flash(`Entrada registrada para ${form.id_material} (+${form.cantidad}).${nA?` ${nA} alerta(s) nueva(s).`:''}${nR?` ${nR} alerta(s) resuelta(s).`:''}`);
      bump(); onClose();
    } catch(err){ fail(err); }
  };
  return (
    <ModalShell title="Registrar entrada" subtitle="Registra ingreso físico de material al inventario." onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Material"><SelectMat materials={materials} value={form.id_material} onChange={v=>set('id_material',v)} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Cantidad"><input className="input-soft" type="number" min="1" required value={form.cantidad} onChange={e=>set('cantidad',e.target.value)} /></Field>
          <Field label="OC (opcional)"><input className="input-soft" value={form.oc} onChange={e=>set('oc',e.target.value)} placeholder="OC-..." /></Field>
        </div>
        <Field label="Nota"><input className="input-soft" value={form.nota} onChange={e=>set('nota',e.target.value)} placeholder="Observación de recepción" /></Field>
        <div className="flex justify-end gap-2 pt-2"><button type="button" onClick={onClose} className="btn-secondary-soft">Cancelar</button><button className="btn-primary-role" style={{background:theme.accent}}><Plus size={16}/>Registrar entrada</button></div>
      </form>
    </ModalShell>
  );
}

function ModalSalida({ onClose, materials, theme, bump, flash, fail }) {
  const [form, setForm] = useState({ id_material:'', cantidad:'', ot:'', tipo_ot:'Correctivo', solicitante:'Mantenimiento' });
  const set = (k,v)=>setForm(f=>({...f,[k]:v}));
  const submit = async (e) => {
    e.preventDefault();
    try {
      await api.createReservation({ id_material: form.id_material, cantidad: Number(form.cantidad), ot: form.ot, tipo_ot: form.tipo_ot, solicitante: form.solicitante, rol:'Administrador de Bodega' });
      // dispatch immediately to reflect salida
      const rs = await api.reservations();
      const created = (rs.reservations||[]).find(r=>r.ot===form.ot && r.id_material===form.id_material && r.estado==='reservado');
      if (created) { await api.dispatchReservation(created.id, { usuario:'bodega' }); await api.closeReservation(created.id, { cantidad_consumida: Number(form.cantidad), notas:'Salida directa registrada desde bodega' }); }
      flash(`Salida registrada para ${form.id_material} (-${form.cantidad}). La cola de prioridad y las alertas ya se recalcularon.`);
      bump(); onClose();
    } catch(err){ fail(err); }
  };
  return (
    <ModalShell title="Registrar salida" subtitle="Descuenta material entregado a mantenimiento/operación." onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Material"><SelectMat materials={materials} value={form.id_material} onChange={v=>set('id_material',v)} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Cantidad"><input className="input-soft" type="number" min="1" required value={form.cantidad} onChange={e=>set('cantidad',e.target.value)} /></Field>
          <Field label="OT / Referencia"><input className="input-soft" required value={form.ot} onChange={e=>set('ot',e.target.value)} placeholder="OT-1024" /></Field>
        </div>
        <Field label="Tipo"><select className="input-soft" value={form.tipo_ot} onChange={e=>set('tipo_ot',e.target.value)}><option>Correctivo</option><option>Preventivo</option><option>Parada de planta</option></select></Field>
        <div className="flex justify-end gap-2 pt-2"><button type="button" onClick={onClose} className="btn-secondary-soft">Cancelar</button><button className="btn-primary-role" style={{background:theme.accent}}><Minus size={16}/>Registrar salida</button></div>
      </form>
    </ModalShell>
  );
}

function ModalAjuste({ onClose, materials, theme, bump, flash, fail }) {
  const [form, setForm] = useState({ id_material:'', stock_fisico_contado:'', motivo:'' });
  const set = (k,v)=>setForm(f=>({...f,[k]:v}));
  const mat = materials.find(m=>m.id_material===form.id_material);
  const submit = async (e) => {
    e.preventDefault();
    try {
      const rr = await api.createCycleCount({ id_material: form.id_material, stock_fisico_contado: Number(form.stock_fisico_contado), motivo: form.motivo, usuario:'Sara Angarita' });
      const nA = (rr.alertas_generadas||[]).length, nR = (rr.alertas_resueltas||[]).length;
      flash(`Ajuste registrado para ${form.id_material}.${nA?` ${nA} alerta(s) nueva(s).`:''}${nR?` ${nR} alerta(s) resuelta(s).`:''}`);
      bump(); onClose();
    } catch(err){ fail(err); }
  };
  return (
    <ModalShell title="Ajuste de inventario" subtitle="Conteo cíclico con trazabilidad (motivo obligatorio)." onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Material"><SelectMat materials={materials} value={form.id_material} onChange={v=>set('id_material',v)} /></Field>
        {mat && <div className="text-xs text-slate-500 bg-slate-50 border border-slate-100 rounded-lg p-3">Stock sistema actual: <span className="font-semibold text-slate-800 tabular-nums">{fmtNum(mat.stock_fisico,0)} {mat.unidad}</span></div>}
        <Field label="Stock físico contado"><input className="input-soft" type="number" min="0" required value={form.stock_fisico_contado} onChange={e=>set('stock_fisico_contado',e.target.value)} /></Field>
        <Field label="Motivo del ajuste"><input className="input-soft" required value={form.motivo} onChange={e=>set('motivo',e.target.value)} placeholder="Diferencia de conteo, daño, merma..." /></Field>
        <div className="flex justify-end gap-2 pt-2"><button type="button" onClick={onClose} className="btn-secondary-soft">Cancelar</button><button className="btn-primary-role" style={{background:theme.accent}}><SlidersHorizontal size={16}/>Guardar ajuste</button></div>
      </form>
    </ModalShell>
  );
}

function ModalUbicaciones({ onClose, theme }) {
  const zonas = [
    { zona:'Zona A', nombre:'Críticos A/B', desc:'Repuestos críticos operativos y de seguridad de proceso.', color:'#EF4444' },
    { zona:'Zona B', nombre:'Rotación C', desc:'Materiales de alta rotación y consumo frecuente.', color:'#3B82F6' },
    { zona:'Zona C', nombre:'Plan / Parada D-E', desc:'Repuestos para mantenimiento programado y paradas de planta.', color:'#8B5CF6' },
  ];
  return (
    <ModalShell title="Gestionar ubicaciones" subtitle="Estructura de zonas del almacén (configuración demo)." onClose={onClose}>
      <div className="space-y-3">
        {zonas.map(z => (
          <div key={z.zona} className="p-4 rounded-xl border border-slate-100 flex items-start gap-3">
            <div className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0" style={{background:`${z.color}12`, color:z.color}}><MapPin size={18}/></div>
            <div className="flex-1"><div className="font-semibold text-slate-800">{z.zona} · {z.nombre}</div><div className="text-sm text-slate-500 mt-0.5">{z.desc}</div></div>
            <Pill tone="green">Activa</Pill>
          </div>
        ))}
        <div className="text-xs text-slate-400 pt-2">En producción esta vista permitiría crear/editar ubicaciones por rack, pasillo y nivel.</div>
      </div>
    </ModalShell>
  );
}

function ModalConsulta({ onClose, materials, orders, theme }) {
  const [q, setQ] = useState('');
  const rows = materials.filter(m => !q || [m.id_material,m.descripcion,m.id_equipo,m.tipo_equipo].some(v=>String(v||'').toLowerCase().includes(q.toLowerCase()))).slice(0,30);
  const openFor = (id) => orders.filter(o=>o.id_material===id && o.estado==='Abierta');
  return (
    <ModalShell title="Consultar inventario" subtitle="Búsqueda rápida por material, equipo o descripción." onClose={onClose} wide>
      <input className="input-soft mb-4" placeholder="Buscar código, descripción o equipo..." value={q} onChange={e=>setQ(e.target.value)} />
      <div className="overflow-auto max-h-[420px] -mx-1">
        <table className="min-w-full">
          <thead><tr>{['Material','Clase','Stock libre','Posición','PP/SM','OC abierta'].map(h=><th key={h} className="th-soft">{h}</th>)}</tr></thead>
          <tbody>
            {rows.map(m => { const oc=openFor(m.id_material); return (
              <tr key={m.id_material} className="hover:bg-slate-50/70">
                <td className="td-soft"><div className="font-medium text-slate-800">{m.id_material}</div><div className="text-xs text-slate-500 truncate max-w-[260px]">{m.descripcion}</div></td>
                <td className="td-soft"><Pill tone={claseTone(m.clase)}>{m.clase}</Pill></td>
                <td className="td-soft tabular-nums font-semibold">{fmtNum(m.stock_libre,0)} <span className="text-slate-400 font-normal">{m.unidad}</span></td>
                <td className="td-soft tabular-nums">{fmtNum(m.posicion_neta,0)}</td>
                <td className="td-soft tabular-nums text-slate-500">{m.pp_operativo||'-'} / {m.sm_vigente||'-'}</td>
                <td className="td-soft text-xs text-slate-500">{oc.length? `Sí · ${String(oc[0].fecha_prometida||'s/f').slice(0,10)}` : 'No'}</td>
              </tr>
            );})}
          </tbody>
        </table>
      </div>
    </ModalShell>
  );
}

function ModalReceive({ onClose, payload, theme, bump, flash, fail }) {
  const o = payload?.order;
  const [cantidad, setCantidad] = useState(o?.cantidad_ordenada || 0);
  if(!o) return null;
  const submit = async (e) => {
    e.preventDefault();
    try { const rr = await api.receivePO(o.id_oc, { cantidad: Number(cantidad), usuario:'Sara Angarita' }); const nA=(rr.alertas_generadas||[]).length, nR=(rr.alertas_resueltas||[]).length; flash(`OC ${o.id_oc} recibida. Stock actualizado.${nA?` ${nA} alerta(s) nueva(s).`:''}${nR?` ${nR} alerta(s) resuelta(s).`:''}`); bump(); onClose(); } catch(err){ fail(err); }
  };
  return (
    <ModalShell title="Confirmar recepción" subtitle={`OC ${o.id_oc} · ${o.id_material}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div className="p-4 rounded-xl bg-slate-50 border border-slate-100 text-sm space-y-1">
          <div><span className="text-slate-500">Material:</span> <span className="font-medium text-slate-800">{o.descripcion||o.id_material}</span></div>
          <div><span className="text-slate-500">Cantidad ordenada:</span> <span className="font-semibold tabular-nums">{fmtNum(o.cantidad_ordenada,0)}</span></div>
          <div><span className="text-slate-500">Fecha prometida:</span> {String(o.fecha_prometida||'-').slice(0,10)}</div>
        </div>
        <Field label="Cantidad a recibir"><input className="input-soft" type="number" min="1" max={o.cantidad_ordenada} value={cantidad} onChange={e=>setCantidad(e.target.value)} /></Field>
        <div className="flex justify-end gap-2 pt-2"><button type="button" onClick={onClose} className="btn-secondary-soft">Cancelar</button><button className="btn-primary-role" style={{background:theme.accent}}><CheckCircle2 size={16}/>Confirmar ingreso</button></div>
      </form>
    </ModalShell>
  );
}

function ModalNiveles({ onClose, materials, theme }) {
  const abc = materials.filter(m=>['A','B','C'].includes(m.clase));
  const sample = abc.slice(0,12);
  return (
    <ModalShell title="Niveles configurados" subtitle="Política PP/SM por material (A/B/C). D/E se gestionan por plan." onClose={onClose} wide>
      <div className="overflow-auto max-h-[420px]">
        <table className="min-w-full">
          <thead><tr>{['Material','Clase','RCA','PP','SM','Horizonte'].map(h=><th key={h} className="th-soft">{h}</th>)}</tr></thead>
          <tbody>
            {sample.map(m=> (
              <tr key={m.id_material}><td className="td-soft font-medium">{m.id_material}</td><td className="td-soft"><Pill tone={claseTone(m.clase)}>{m.clase}</Pill></td><td className="td-soft tabular-nums">{fmtNum(m.rca,2)}</td><td className="td-soft tabular-nums">{m.pp_operativo}</td><td className="td-soft tabular-nums">{m.sm_vigente}</td><td className="td-soft text-slate-500">{m.horizonte_vigente ?? m.horizonte_anios} año(s)</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="text-xs text-slate-400 mt-3">Cálculo: PP = ceil(LT × RCA / 360), SM = max(PP, ceil(RCA × horizonte)). A/B usan max(consumo_3años/3, instalados×0.20).</div>
    </ModalShell>
  );
}

function ModalMantenimiento({ onClose, plans, materials, theme, flash }) {
  const [form, setForm] = useState({ id_plan:'', id_material:'', fecha:'', nota:'' });
  const set=(k,v)=>setForm(f=>({...f,[k]:v}));
  const submit = (e)=>{ e.preventDefault(); flash(`Mantenimiento ${form.id_plan||form.id_material} registrado (demo local).`); onClose(); };
  return (
    <ModalShell title="Registrar mantenimiento" subtitle="Asocia una ejecución/avance al plan de mantenimiento." onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Plan (opcional)"><select className="input-soft" value={form.id_plan} onChange={e=>set('id_plan',e.target.value)}><option value="">Seleccionar plan...</option>{plans.slice(0,60).map(p=><option key={p.id_plan} value={p.id_plan}>{p.id_plan} · {p.id_material} · {String(p.fecha_programada).slice(0,10)}</option>)}</select></Field>
        <Field label="Material"><SelectMat materials={materials} value={form.id_material} onChange={v=>set('id_material',v)} /></Field>
        <Field label="Fecha ejecución"><input className="input-soft" type="date" value={form.fecha} onChange={e=>set('fecha',e.target.value)} /></Field>
        <Field label="Nota"><input className="input-soft" value={form.nota} onChange={e=>set('nota',e.target.value)} placeholder="Trabajo realizado / hallazgos" /></Field>
        <div className="flex justify-end gap-2 pt-2"><button type="button" onClick={onClose} className="btn-secondary-soft">Cancelar</button><button className="btn-primary-role" style={{background:theme.accent}}><Wrench size={16}/>Registrar</button></div>
      </form>
    </ModalShell>
  );
}

function ModalSolicitar({ onClose, materials, theme, bump, flash, fail }) {
  const [form, setForm] = useState({ id_material:'', cantidad:'', ot:'', tipo_ot:'Correctivo', solicitante:'Responsable de Mantenimiento' });
  const set=(k,v)=>setForm(f=>({...f,[k]:v}));
  const submit = async (e) => {
    e.preventDefault();
    try {
      const rr = await api.createReservation({ id_material: form.id_material, cantidad: Number(form.cantidad), ot: form.ot, tipo_ot: form.tipo_ot, solicitante: form.solicitante, rol:'Responsable de Mantenimiento' });
      const nA = (rr.alertas_generadas||[]).length;
      flash(`Solicitud creada para ${form.id_material} (${form.cantidad}).${nA?` ${nA} alerta(s) nueva(s) por bajo stock libre/PP.`:''}`);
      bump(); onClose();
    } catch(err){ fail(err); }
  };
  return (
    <ModalShell title="Solicitar repuestos" subtitle="Crea una reserva/solicitud trazable para una OT." onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Material"><SelectMat materials={materials} value={form.id_material} onChange={v=>set('id_material',v)} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Cantidad"><input className="input-soft" type="number" min="1" required value={form.cantidad} onChange={e=>set('cantidad',e.target.value)} /></Field>
          <Field label="OT"><input className="input-soft" required value={form.ot} onChange={e=>set('ot',e.target.value)} placeholder="OT-2045" /></Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Tipo de trabajo"><select className="input-soft" value={form.tipo_ot} onChange={e=>set('tipo_ot',e.target.value)}><option>Correctivo</option><option>Preventivo</option><option>Predictivo</option><option>Parada de planta</option></select></Field>
          <Field label="Solicitante"><input className="input-soft" value={form.solicitante} onChange={e=>set('solicitante',e.target.value)} /></Field>
        </div>
        <div className="flex justify-end gap-2 pt-2"><button type="button" onClick={onClose} className="btn-secondary-soft">Cancelar</button><button className="btn-primary-role" style={{background:theme.accent}}><Package size={16}/>Crear solicitud</button></div>
      </form>
    </ModalShell>
  );
}

function ModalReporte({ onClose, plans, materials, reservations, theme }) {
  const deficit = plans.filter(p=>p.tiene_deficit && String(p.estado).toLowerCase()==='pendiente');
  const download = () => {
    const rows = [['id_plan','id_material','descripcion','fecha_programada','cantidad_planificada','disponible_neto','faltante_neto','clase','score_criticidad'],
      ...deficit.map(p=>[p.id_plan,p.id_material,p.descripcion,p.fecha_programada,p.cantidad_planificada,p.disponible_neto,p.faltante_neto,p.clase,p.score_criticidad])];
    const csv = rows.map(r=>r.map(v=>`"${String(v??'').replace(/"/g,'""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], {type:'text/csv;charset=utf-8;'});
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'reporte_mantenimiento_riesgo.csv'; a.click(); URL.revokeObjectURL(a.href);
  };
  return (
    <ModalShell title="Generar reporte" subtitle="Resumen operativo de mantenimiento y riesgo por repuestos." onClose={onClose}>
      <div className="space-y-4">
        <div className="grid grid-cols-3 gap-3">
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-100"><div className="text-xs text-slate-500">Planes pendientes</div><div className="text-xl font-bold tabular-nums">{plans.filter(p=>String(p.estado).toLowerCase()==='pendiente').length}</div></div>
          <div className="p-3 rounded-xl bg-red-50 border border-red-100"><div className="text-xs text-red-600">En riesgo (déficit)</div><div className="text-xl font-bold tabular-nums text-red-700">{deficit.length}</div></div>
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-100"><div className="text-xs text-slate-500">Solicitudes</div><div className="text-xl font-bold tabular-nums">{reservations.length}</div></div>
        </div>
        <div className="max-h-[260px] overflow-auto border border-slate-100 rounded-xl">
          <table className="min-w-full"><thead><tr>{['Plan','Material','Fecha','Faltante'].map(h=><th key={h} className="th-soft">{h}</th>)}</tr></thead>
            <tbody>{deficit.slice(0,20).map(p=>(<tr key={p.id_plan}><td className="td-soft">{p.id_plan}</td><td className="td-soft">{p.id_material}</td><td className="td-soft">{String(p.fecha_programada).slice(0,10)}</td><td className="td-soft tabular-nums text-red-600 font-semibold">{fmtNum(p.faltante_neto,0)}</td></tr>))}{deficit.length===0&&<tr><td colSpan={4}><Empty text="Sin déficits."/></td></tr>}</tbody>
          </table>
        </div>
        <div className="flex justify-end gap-2"><button onClick={onClose} className="btn-secondary-soft">Cerrar</button><button onClick={download} className="btn-primary-role" style={{background:theme.accent}}><FileDown size={16}/>Descargar CSV</button></div>
      </div>
    </ModalShell>
  );
}

function ModalAprobarOC({ onClose, payload, theme, bump, flash, fail }) {
  const r = payload?.rec;
  const [cantidad, setCantidad] = useState(r?.cantidad_sugerida || 0);
  if(!r) return null;
  const submit = async (e) => {
    e.preventDefault();
    try {
      const id_oc = `OC-ADIN-${r.id_material}-${Date.now().toString().slice(-5)}`;
      await api.createPO({ id_oc, id_material: r.id_material, cantidad: Number(cantidad), proveedor: r.id_proveedor||'N/A', origen_compra:'Aprobación ADIN (simulador)', precio_unitario_cop: r.costo_unitario_cop||0, fecha_prometida: new Date(Date.now()+ (Number(r.demora_efectiva_dias||30))*86400000).toISOString().slice(0,10) });
      flash(`OC ${id_oc} creada para ${r.id_material} (${cantidad} ${r.unidad}).`);
      bump(); onClose();
    } catch(err){ fail(err); }
  };
  return (
    <ModalShell title="Aprobar orden de compra" subtitle={`Sugerencia ADIN para ${r.id_material}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div className="p-4 rounded-xl bg-slate-50 border border-slate-100 text-sm space-y-1.5">
          <div className="font-semibold text-slate-800">{r.id_material} · {r.descripcion}</div>
          <div className="text-slate-500">Clase {r.clase} · Score <span className="font-semibold text-slate-800">{fmtNum(r.score_criticidad,2)}</span> · {r.nivel_criticidad}</div>
          <div className="text-slate-500">Posición neta <span className="tabular-nums font-medium text-slate-800">{fmtNum(r.posicion_neta,0)}</span> vs PP <span className="tabular-nums font-medium text-slate-800">{fmtNum(r.pp_operativo,0)}</span> · quiebre {fmtNum(r.prob_quiebre_pct,0)}%</div>
          <div className="text-slate-500">Costo unitario {fmtCOP(r.costo_unitario_cop||0)} · total sugerido {moneyM(r.costo_total_sugerido||0)}</div>
        </div>
        <Field label="Cantidad a aprobar"><input className="input-soft" type="number" min="1" required value={cantidad} onChange={e=>setCantidad(e.target.value)} /></Field>
        <div className="flex justify-end gap-2 pt-2"><button type="button" onClick={onClose} className="btn-secondary-soft">Cancelar</button><button className="btn-primary-role" style={{background:theme.accent}}><ShoppingCart size={16}/>Aprobar OC</button></div>
      </form>
    </ModalShell>
  );
}

function ModalDetalle({ onClose, payload, theme }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const id = payload?.id;
  useEffect(() => {
    if (!id) return;
    api.material(id).then(setData).catch(e => setErr(e.message || String(e)));
  }, [id]);
  const m = data?.material || {};
  const rec = data?.recommendation || {};
  const hist = (data?.historico || []).slice(-12);
  const comprasAbiertas = (data?.compras || []).filter(c => String(c.estado).toLowerCase() !== 'recibida');
  const isABCm = ['A','B','C'].includes(m.clase);
  const stat = (l, v) => (
    <div className="p-3 rounded-xl bg-slate-50 border border-slate-100"><div className="text-[11px] text-slate-500">{l}</div><div className="text-base font-bold text-slate-900 tabular-nums mt-1">{v}</div></div>
  );
  return (
    <ModalShell title={`Detalle ${id || ''}`} subtitle={m.descripcion ? `${m.descripcion} · ${m.familia||''} · ${m.id_equipo||''} (${m.tipo_equipo||''})` : 'Cargando ficha del material...'} onClose={onClose} wide>
      {err && <div className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-xl p-3">{err}</div>}
      {!data && !err && <div className="text-sm text-slate-500 p-4">Cargando...</div>}
      {data && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2 items-center">
            <Pill tone={claseTone(m.clase)}>{`Clase ${m.clase||'-'}`}</Pill>
            <Pill tone={critTone(m.nivel_criticidad)}>{m.nivel_criticidad||'-'}</Pill>
            <Pill tone="neutral">{`${m.unidad||''} · ${fmtCOP(m.costo_unitario_cop||0)}`}</Pill>
            {m.requiere_validacion_tecnica && <Pill tone="amber">A/B sin consumo: validación técnica humana</Pill>}
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {stat('Stock físico', `${fmtNum(m.stock_fisico||0,0)} ${m.unidad||''}`)}
            {stat('Reservado OT', fmtNum(m.reservado_ot||0,0))}
            {stat('Stock libre', fmtNum(m.stock_libre||0,0))}
            {stat('OC abiertas (pendiente)', fmtNum(m.compras_pendientes||0,0))}
            {stat('Posición (físico+abiertas)', fmtNum(m.posicion_inventario||0,0))}
            {stat(isABCm ? 'PP / SM vigente' : 'PP / SM', isABCm ? `${m.pp_operativo||'-'} / ${m.sm_vigente||'-'}` : 'No aplica (D/E por plan)')}
            {stat('RCA (anual)', fmtNum(m.rca||0,2))}
            {stat('Horizonte SM', `${m.horizonte_vigente ?? m.horizonte_anios ?? '-'} años`)}
            {stat('Demanda 60m', fmtNum(m.demanda_60m||0,0))}
            {stat('Consumo 60m', fmtNum(m.consumo_60m||0,0))}
            {stat('Faltantes 60m', fmtNum(m.faltantes_60m||0,0))}
            {stat('Pronóstico 12m', `${fmtNum(m.demanda_pronosticada_12m||0,1)} (${m.forecast_method||'-'})`)}
            {stat('Demora catálogo / efectiva', `${fmtNum(m.demora_catalogo_dias||0,0)}d / ${fmtNum(m.demora_efectiva_dias||0,0)}d`)}
            {stat('ROP IA (p90) / P(quiebre)', isABCm ? `${fmtNum(m.rop_ia||0,0)} / ${fmtNum(m.prob_quiebre_pct||0,1)}%` : 'No aplica (D/E)')}
            {stat('Score criticidad', fmtNum(m.score_criticidad||0,2))}
            {stat('Backtest mejora %', data.backtest?.mejora_pct==null ? 'n/a' : `${fmtNum(data.backtest.mejora_pct,1)}%`)}
          </div>
          {rec && rec.decision && (
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-100 text-sm">
              <div className="font-semibold text-slate-800">Recomendación: {rec.decision}{rec.cantidad_sugerida>0 ? ` · ${fmtNum(rec.cantidad_sugerida,0)} ${rec.unidad||m.unidad||''}` : ''}</div>
              <div className="text-slate-600 mt-1">{rec.motivo_accion}</div>
            </div>
          )}
          <div>
            <div className="text-sm font-semibold text-slate-800 mb-2">Últimos 12 meses (demanda = consumo + faltante)</div>
            <div className="overflow-auto max-h-[240px] border border-slate-100 rounded-xl">
              <table className="min-w-full"><thead><tr>{['Mes','Demanda','Consumo','Faltante','Stock final','Tránsito'].map(h=><th key={h} className="th-soft">{h}</th>)}</tr></thead>
                <tbody>
                  {hist.map(h => (<tr key={h.mes}><td className="td-soft whitespace-nowrap">{String(h.mes||'').slice(0,7)}</td><td className="td-soft tabular-nums">{fmtNum(h.demanda||0,0)}</td><td className="td-soft tabular-nums">{fmtNum(h.consumo||0,0)}</td><td className="td-soft tabular-nums">{fmtNum(h.faltante||0,0)}</td><td className="td-soft tabular-nums">{fmtNum(h.stock_final||0,0)}</td><td className="td-soft tabular-nums">{fmtNum(h.en_transito_final||0,0)}</td></tr>))}
                  {hist.length===0 && <tr><td colSpan={6}><Empty text="Sin historia mensual (código nuevo: consumo 0 = no observado)."/></td></tr>}
                </tbody>
              </table>
            </div>
          </div>
          <div className="text-xs text-slate-500">OC abiertas del Excel: {comprasAbiertas.length ? comprasAbiertas.map(c=>c.id_oc).join(', ') : 'ninguna'} · Planes del material: {(data.planes||[]).length}</div>
        </div>
      )}
    </ModalShell>
  );
}

function ModalCargaInteligente({ onClose, theme, bump, flash, fail, refreshStatus, status }) {
  const [file, setFile] = useState(null);
  const [phase, setPhase] = useState("idle"); // idle | previewing | previewed | applying
  const [quality, setQuality] = useState(null);
  const [error, setError] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const [confirmDefault, setConfirmDefault] = useState(false);
  const [jobStages, setJobStages] = useState([]);
  const [jobResult, setJobResult] = useState(null);
  const inputRef = React.useRef(null);

  const validarArchivo = (f) => {
    if (!f) return "Selecciona un archivo Excel (.xlsx o .xls).";
    if (!/\.xlsx?$/i.test(f.name)) return "Solo se permiten archivos Excel .xlsx/.xls.";
    if (f.size > 30 * 1024 * 1024) return "El archivo supera el máximo de 30 MB.";
    return "";
  };
  const selectFile = (f) => {
    const err = validarArchivo(f);
    setError(err);
    setFile(err ? null : f);
    setQuality(null);
    setPhase("idle");
  };
  const analizar = async () => {
    if (!file) { setError("Primero selecciona un archivo Excel."); return; }
    setPhase("previewing"); setError("");
    try {
      const r = await api.previewUpload(file);
      setQuality(r.quality || null);
      setPhase("previewed");
    } catch (e) {
      setPhase("idle");
      setError(e.message || String(e));
    }
  };
  const aplicar = async () => {
    if (!file) return;
    setPhase("applying"); setError(""); setJobStages([]); setJobResult(null);
    try {
      const { jobId } = await api.startUploadJob(file);
      let job = null;
      // Polling del progreso por etapas (conteos reales del servidor)
      for (;;) {
        const r = await api.getUploadJob(jobId);
        job = r.job;
        setJobStages(job.stages || []);
        if (job.status === "done") break;
        if (job.status === "error") throw new Error(job.error || "Error durante la carga");
        await new Promise(res => setTimeout(res, 300));
      }
      if (job.quality) setQuality(job.quality);
      setJobResult(job.result || null);
      setJobStages(job.stages || []);
      setPhase("done");
      if (refreshStatus) await refreshStatus();
      bump();
    } catch (e) {
      setPhase("error");
      setError(e.message || String(e));
    }
  };
  const cerrarConResumen = () => {
    if (jobResult) flash(`Carga aplicada: ${jobResult.counts?.Catalogo ?? "-"} materiales · ${jobResult.counts?.Historico_mensual ?? "-"} filas históricas · ${jobResult.alerts_activas ?? 0} alertas activas · ${jobResult.durationMs ? `${(jobResult.durationMs/1000).toFixed(1)} s` : ""}.`);
    onClose();
  };
  const cargarDefault = async () => {
    try {
      const s = await api.loadDefault();
      if (refreshStatus) await refreshStatus();
      flash(`Excel por defecto cargado: ${s.source || s.sourceName || "data/"}.`);
      bump(); onClose();
    } catch (e) { fail(e); }
  };

  const q = quality || {};
  const rowsRead = q.rows_read || {};
  const sheets = q.sheets_detected || [];
  const kpiBox = (l, v, sub) => (
    <div className="p-3 rounded-xl bg-slate-50 border border-slate-100"><div className="text-[11px] text-slate-500">{l}</div><div className="text-lg font-bold text-slate-900 tabular-nums mt-1">{v}</div>{sub && <div className="text-[11px] text-slate-400">{sub}</div>}</div>
  );

  return (
    <ModalShell title="Carga inteligente de datos" subtitle="Sube un Excel del reto, revisa el informe de calidad y confirma el reemplazo. La vista previa no modifica los datos actuales." onClose={onClose} wide>
      <div className="space-y-4">
        <div className="text-xs text-slate-500 bg-slate-50 border border-slate-100 rounded-xl p-3">
          Dataset actual: <span className="font-semibold text-slate-800">{status?.sourceName || status?.source || "sin cargar"}</span>
          {status?.counts ? ` · ${status.counts.Catalogo || 0} materiales` : ""}
        </div>

        <div
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => { e.preventDefault(); setDragOver(false); selectFile(e.dataTransfer.files?.[0] || null); }}
          onClick={() => inputRef.current?.click()}
          className={cls("border-2 border-dashed rounded-2xl p-8 text-center cursor-pointer transition-colors", dragOver ? "border-orange-400 bg-orange-50" : "border-slate-200 bg-slate-50/60 hover:border-slate-300")}
        >
          <input ref={inputRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={(e) => selectFile(e.target.files?.[0] || null)} />
          <Upload size={30} className="mx-auto text-slate-400" />
          <div className="font-semibold text-slate-800 mt-2">{file ? file.name : "Arrastra el Excel aquí o haz clic para seleccionarlo"}</div>
          <div className="text-xs text-slate-500 mt-1">{file ? `${(file.size / 1024 / 1024).toFixed(2)} MB · listo para analizar` : ".xlsx / .xls · máximo 30 MB · el mapeo de columnas es tolerante a sinónimos ERP"}</div>
        </div>

        {error && <div className="text-sm text-red-700 bg-red-50 border border-red-100 rounded-xl p-3">{error}</div>}

        {phase === "previewed" && quality && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              {kpiBox("Materiales (Catalogo)", fmtNum(rowsRead.Catalogo ?? 0, 0), "filas leídas")}
              {kpiBox("Meses de historia", fmtNum(q.months_detected ?? 0, 0), q.month_range ? `${String(q.month_range.from).slice(0,7)} a ${String(q.month_range.to).slice(0,7)}` : "")}
              {kpiBox("Materiales con historia", fmtNum(q.materials_in_history ?? 0, 0), "de 100 en el reto")}
              {kpiBox("Claves duplicadas", fmtNum(q.hist_duplicate_keys ?? 0, 0), "mes + id_material")}
              {kpiBox("Compras con plan", fmtNum(q.compras_with_plan ?? 0, 0), `${fmtNum(q.compras_plan_not_found ?? 0, 0)} huérfanas`)}
              {kpiBox("Fechas inválidas (hist.)", fmtNum(q.hist_invalid_dates ?? 0, 0), "mes vacío o no parseable")}
              {kpiBox("Unidades detectadas", (q.units_detected || []).join(", ") || "-", "no se suman unidades distintas")}
              {kpiBox("Histórico (filas)", fmtNum(rowsRead.Historico_mensual ?? 0, 0), `Compras ${fmtNum(rowsRead.Compras ?? 0,0)} · Planes ${fmtNum(rowsRead.Planes ?? 0,0)}`)}
            </div>
            {sheets.length > 0 && (
              <div className="overflow-auto max-h-[180px] border border-slate-100 rounded-xl">
                <table className="min-w-full"><thead><tr>{['Hoja','Filas','Columnas mapeadas','Sin mapear'].map(h=><th key={h} className="th-soft">{h}</th>)}</tr></thead>
                  <tbody>{sheets.map(s => (<tr key={s.sheet}><td className="td-soft font-medium">{s.sheet}</td><td className="td-soft tabular-nums">{fmtNum(s.rows||0,0)}</td><td className="td-soft tabular-nums">{fmtNum(s.mapped||0,0)}</td><td className="td-soft tabular-nums">{fmtNum(s.missing||0,0)}</td></tr>))}</tbody>
                </table>
              </div>
            )}
            {(q.warnings || []).length > 0 ? (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs space-y-1 max-h-[140px] overflow-auto">
                <div className="font-semibold">Advertencias de calidad ({q.warnings.length})</div>
                {q.warnings.map((w, i) => <div key={i}>• {w}</div>)}
              </div>
            ) : (
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-100 text-emerald-800 text-xs">Sin advertencias: el archivo supera las validaciones de estructura, claves y cobertura.</div>
            )}
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs">
              Al confirmar se reemplaza el dataset actual: se recalculan pronóstico/backtest, se reemplazan las OCs sembradas del Excel y se regeneran snapshots y alertas. Las reservas, recepciones y conteos ya registrados se conservan por <span className="font-semibold">id_material</span>.
            </div>
          </div>
        )}

        {(phase === "applying" || phase === "done" || phase === "error") && jobStages.length > 0 && (
          <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/60">
            <div className="text-sm font-bold text-slate-800 mb-2">{phase === "done" ? "Resumen de subida" : "Procesando la carga, etapa por etapa…"}</div>
            <ul className="space-y-2">
              {jobStages.map(s => (
                <li key={s.key} className="flex items-start gap-2 text-sm">
                  {s.status === "ok" ? <CheckCircle2 size={16} className="text-emerald-600 mt-0.5 shrink-0"/>
                    : s.status === "activa" ? <RefreshCw size={16} className="text-orange-500 mt-0.5 shrink-0 animate-spin"/>
                    : s.status === "error" ? <X size={16} className="text-red-500 mt-0.5 shrink-0"/>
                    : <span className="w-4 h-4 rounded-full border-2 border-slate-300 mt-0.5 shrink-0 inline-block"/>}
                  <span>
                    <span className={cls(s.status === "pendiente" ? "text-slate-400" : "text-slate-700 font-medium")}>{s.label}</span>
                    {s.detail && <span className="block text-xs text-slate-500">{s.detail}</span>}
                  </span>
                </li>
              ))}
            </ul>
            {phase === "done" && jobResult && (
              <div className="mt-3 pt-3 border-t border-slate-200 grid grid-cols-2 md:grid-cols-4 gap-3">
                {kpiBox("Materiales cargados", fmtNum(jobResult.counts?.Catalogo ?? 0, 0), "Catalogo")}
                {kpiBox("Filas históricas", fmtNum(jobResult.counts?.Historico_mensual ?? 0, 0), "Historico_mensual")}
                {kpiBox("Alertas activas", fmtNum(jobResult.alerts_activas ?? 0, 0), "validación inicial")}
                {kpiBox("Duración del proceso", jobResult.durationMs ? `${(jobResult.durationMs/1000).toFixed(1)} s` : "-", "lectura + base + validación")}
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <button type="button" onClick={() => (confirmDefault ? cargarDefault() : setConfirmDefault(true))} className="text-xs font-semibold text-slate-500 hover:text-slate-700 underline underline-offset-2">
            {confirmDefault ? "Confirmar: cargar Excel por defecto de ./data" : "Volver al Excel por defecto (./data)"}
          </button>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="btn-secondary-soft">Cancelar</button>
            {phase === "done" ? (
              <button type="button" onClick={cerrarConResumen} className="btn-primary-role" style={{background: theme.accent}}>
                <CheckCircle2 size={16}/>Cerrar — datos actualizados
              </button>
            ) : phase === "applying" ? (
              <button type="button" disabled className="btn-primary-role disabled:opacity-50" style={{background: theme.accent}}>
                <RefreshCw size={16} className="animate-spin"/>Aplicando…
              </button>
            ) : phase !== "previewed" ? (
              <button type="button" onClick={analizar} disabled={!file || phase === "previewing"} className="btn-primary-role disabled:opacity-50" style={{background: theme.accent}}>
                <Search size={16}/>{phase === "previewing" ? "Analizando…" : "Analizar archivo"}
              </button>
            ) : (
              <button type="button" onClick={aplicar} className="btn-primary-role disabled:opacity-50" style={{background: theme.accent}}>
                <CheckCircle2 size={16}/>Reemplazar datos con este archivo
              </button>
            )}
          </div>
        </div>
      </div>
    </ModalShell>
  );
}

function ModalExport({ onClose, recs, theme, flash }) {
  const download = () => {
    const header = ['id_material','descripcion','clase','familia','id_equipo','nivel_criticidad','score_criticidad','stock_fisico','stock_libre','compras_pendientes','posicion_inventario','posicion_neta','pp_operativo','sm_vigente','cantidad_sugerida','unidad','costo_unitario_cop','costo_total_sugerido','demora_efectiva_dias','demora_catalogo_dias','demanda_pronosticada_12m','prob_quiebre_pct','requiere_validacion_tecnica','fecha_proximo_plan','decision','motivo_accion'];
    const rows = [header, ...recs.map(r=>header.map(k=>r[k]??''))];
    const csv = rows.map(r=>r.map(v=>`"${String(v).replace(/"/g,'""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], {type:'text/csv;charset=utf-8;'});
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'recomendaciones_adin.csv'; a.click(); URL.revokeObjectURL(a.href);
    flash('CSV exportado.');
  };
  return (
    <ModalShell title="Exportar recomendaciones" subtitle="Descarga la cola priorizada ADIN como CSV (Excel-compatible)." onClose={onClose}>
      <div className="space-y-4">
        <div className="p-4 rounded-xl bg-slate-50 border border-slate-100 text-sm text-slate-600">Se exportarán <span className="font-semibold text-slate-800 tabular-nums">{recs.length}</span> materiales con score, posición, PP/SM, cantidad sugerida y costo.</div>
        <div className="flex justify-end gap-2"><button onClick={onClose} className="btn-secondary-soft">Cancelar</button><button onClick={download} className="btn-primary-role" style={{background:theme.accent}}><FileDown size={16}/>Exportar CSV</button></div>
      </div>
    </ModalShell>
  );
}
