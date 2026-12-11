import { getComputed, getMaterialDetail, getKpis, getPlansView, getStatus, getDashboardExtras, getInventoryAlerts, resolveInventoryAlert, validarInventario, getNotifications, unreadCount, markNotificationRead, markAllNotificationsRead, NOTIF_ROLES } from "../engine/store.js";
import { normalizeWeights, DEFAULT_WEIGHTS } from "../engine/criticality.js";

export function registerAnalyticsRoutes(app) {
  app.get("/api/status", (_req, res) => {
    try { res.json({ ok: true, ...getStatus() }); }
    catch (e) { res.json({ ok: true, loaded: false, error: e.message }); }
  });

  app.get("/api/kpis", (req, res) => {
    try {
      const horizon = req.query.horizon ? Number(req.query.horizon) : undefined;
      const budget = req.query.budget_mcop != null ? Number(req.query.budget_mcop) : undefined;
      const weights = parseWeights(req.query);
      const comp = getComputed(weights, horizon, budget);
      res.json({ ok: true, kpis: getKpis(), weights: comp.weights, horizonYears: comp.horizonYears, budgetMcop: comp.budgetMcop, computedAt: comp.computedAt });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
  });

  app.get("/api/materials", (req, res) => {
    try {
      const comp = getComputed(parseWeights(req.query), req.query.horizon, req.query.budget_mcop);
      const { clase, nivel, q } = req.query;
      let rows = comp.materials;
      if (clase) rows = rows.filter((m) => String(m.clase).toUpperCase() === String(clase).toUpperCase());
      if (nivel) rows = rows.filter((m) => String(m.nivel_criticidad).startsWith(String(nivel)));
      if (q) {
        const s = String(q).toLowerCase();
        rows = rows.filter((m) => [m.id_material, m.descripcion, m.id_equipo, m.tipo_equipo, m.familia, m.marca].some(v => String(v||"").toLowerCase().includes(s)));
      }
      res.json({ ok: true, count: rows.length, materials: rows, weights: comp.weights, horizonYears: comp.horizonYears });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
  });

  app.get("/api/materials/:id", (req, res) => {
    try {
      const detail = getMaterialDetail(req.params.id);
      if (!detail) return res.status(404).json({ ok: false, error: "Material no encontrado" });
      res.json({ ok: true, ...detail });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
  });

  app.get("/api/correlation", (req, res) => {
    try {
      const comp = getComputed(parseWeights(req.query), req.query.horizon, req.query.budget_mcop);
      res.json({ ok: true, ...comp.correlation });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
  });

  app.get("/api/recommendations", (req, res) => {
    try {
      const comp = getComputed(parseWeights(req.query), req.query.horizon, req.query.budget_mcop);
      let rows = comp.recommendations;
      const { clase, nivel, onlySuggested } = req.query;
      if (clase) rows = rows.filter((r) => String(r.clase).toUpperCase() === String(clase).toUpperCase());
      if (nivel) rows = rows.filter((r) => String(r.nivel_criticidad).startsWith(String(nivel)));
      if (String(onlySuggested) === "true") rows = rows.filter((r) => r.cantidad_sugerida > 0);
      res.json({ ok: true, count: rows.length, recommendations: rows, optimizer: comp.optimizer, backtest: comp.backtest });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
  });

  app.get("/api/optimizer", (req, res) => {
    try {
      const comp = getComputed(parseWeights(req.query), req.query.horizon, req.query.budget_mcop);
      res.json({ ok: true, optimizer: comp.optimizer, budgetMcop: comp.budgetMcop });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
  });

  app.get("/api/backtest", (req, res) => {
    try {
      const comp = getComputed(parseWeights(req.query), req.query.horizon, req.query.budget_mcop);
      const details = comp.materials.map((m) => ({
        id_material: m.id_material, descripcion: m.descripcion, clase: m.clase,
        mae_referencia: m.backtest?.mae_referencia, mae_ia: m.backtest?.mae_ia,
        wape_referencia: m.backtest?.wape_referencia, wape_ia: m.backtest?.wape_ia,
        suma_actual_test: m.backtest?.suma_actual_test,
        mejora_pct: m.backtest?.mejora_pct, metodo: m.backtest?.iaMethod, ok: m.backtest?.ok,
      })).filter(x => x.ok);
      res.json({ ok: true, aggregate: comp.backtest, details });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
  });

  app.get("/api/plans", (_req, res) => {
    try {
      const plans = getPlansView();
      res.json({ ok: true, plans, pendientes: plans.filter(p=>String(p.estado).toLowerCase()==='pendiente') });
    } catch (e) { res.status(400).json({ ok:false, error:e.message }); }
  });

  app.get("/api/inventory-alerts", (req, res) => {
    try { res.json({ ok: true, alerts: getInventoryAlerts(req.query.estado || null) }); }
    catch (e) { res.status(400).json({ ok:false, error:e.message }); }
  });

  app.post("/api/inventory-alerts/:id/resolve", (req, res) => {
    try {
      const row = resolveInventoryAlert(req.params.id, req.body?.usuario || "bodega");
      if (!row) return res.status(404).json({ ok:false, error:"Alerta no encontrada" });
      res.json({ ok:true, alert: row });
    } catch (e) { res.status(400).json({ ok:false, error:e.message }); }
  });

  app.post("/api/inventory/validate", (req, res) => {
    try {
      const id = req.body?.id_material || null;
      const result = validarInventario(id ? [id] : null, "REVALIDACION_MANUAL");
      res.json({ ok:true, ...result });
    } catch (e) { res.status(400).json({ ok:false, error:e.message }); }
  });

  app.get("/api/notifications", (req, res) => {
    try {
      const rol = req.query.rol || null;
      if (rol && !NOTIF_ROLES.includes(rol)) return res.status(400).json({ ok:false, error:"rol debe ser bodega, mantenimiento o planificador" });
      const solo = String(req.query.soloNoLeidas) === "true";
      res.json({ ok:true, notifications: getNotifications(rol, solo, req.query.limit), unread: unreadCount(rol) });
    } catch (e) { res.status(400).json({ ok:false, error:e.message }); }
  });

  app.get("/api/notifications/unread-count", (req, res) => {
    try {
      const rol = req.query.rol || null;
      if (rol && !NOTIF_ROLES.includes(rol)) return res.status(400).json({ ok:false, error:"rol debe ser bodega, mantenimiento o planificador" });
      res.json({ ok:true, unread: unreadCount(rol) });
    } catch (e) { res.status(400).json({ ok:false, error:e.message }); }
  });

  app.post("/api/notifications/read-all", (req, res) => {
    try {
      const rol = req.body?.rol || null;
      if (rol && !NOTIF_ROLES.includes(rol)) return res.status(400).json({ ok:false, error:"rol debe ser bodega, mantenimiento o planificador" });
      res.json({ ok:true, unread: markAllNotificationsRead(rol) });
    } catch (e) { res.status(400).json({ ok:false, error:e.message }); }
  });

  app.post("/api/notifications/:id/read", (req, res) => {
    try {
      const row = markNotificationRead(req.params.id);
      if (!row) return res.status(404).json({ ok:false, error:"Notificación no encontrada" });
      res.json({ ok:true, notification: row });
    } catch (e) { res.status(400).json({ ok:false, error:e.message }); }
  });

  app.get("/api/dashboard", (_req, res) => {
    try {
      res.json({ ok: true, dashboard: getDashboardExtras() });
    } catch (e) { res.status(400).json({ ok:false, error:e.message }); }
  });
}

function parseWeights(q) {
  const has = q.w_utilidad != null || q.w_demora != null || q.w_precio != null || q.w_riesgo != null;
  if (!has) return undefined;
  return normalizeWeights({
    w_utilidad: Number(q.w_utilidad ?? DEFAULT_WEIGHTS.w_utilidad),
    w_demora: Number(q.w_demora ?? DEFAULT_WEIGHTS.w_demora),
    w_precio: Number(q.w_precio ?? DEFAULT_WEIGHTS.w_precio),
    w_riesgo: Number(q.w_riesgo ?? DEFAULT_WEIGHTS.w_riesgo),
  });
}

