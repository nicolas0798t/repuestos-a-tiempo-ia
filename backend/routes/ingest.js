import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import multer from "multer";
import { loadFromPath, loadFromPathAsync, tryLoadDefault, getStatus, resetDemo, getOpenPOsEnriched, validarMaterial, getInventoryAlerts, notificarEvento } from "../engine/store.js";
import { loadWorkbook } from "../ingest/loader.js";

function revalidar(idMaterial, accion) { try { return validarMaterial(idMaterial, accion); } catch (e) { console.warn("[validar]", e.message); return null; } }
function notif(roles, tipo, titulo, mensaje, idMaterial, entidad, entidadId) { try { return notificarEvento(roles, tipo, titulo, mensaje, idMaterial, entidad, entidadId); } catch (e) { console.warn("[notif]", e.message); return []; } }
import { dbRun, dbAll, dbGet, logAudit } from "../db/sqlite.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..", "..");
const DATA_DIR = path.join(ROOT, "data");
const UPLOADS = path.join(DATA_DIR, "uploads");
if (!fs.existsSync(UPLOADS)) fs.mkdirSync(UPLOADS, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOADS),
    filename: (_req, file, cb) => {
      const safe = file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_");
      cb(null, `${Date.now()}-${safe}`);
    }
  }),
  fileFilter: (_req, file, cb) => {
    if (/\.xlsx?$/i.test(file.originalname)) cb(null, true);
    else cb(new Error("Solo se permiten archivos Excel .xlsx/.xls"));
  },
  limits: { fileSize: 30 * 1024 * 1024 }
});

export function registerIngestRoutes(app) {
  app.get("/api/ingest/status", (_req, res) => {
    res.json({ ok: true, ...getStatus() });
  });

  app.post("/api/ingest/load-default", (_req, res) => {
    try {
      const r = tryLoadDefault();
      res.json({ ok: true, ...r });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
  });

  // Vista previa: analiza el workbook SIN mutar el estado actual (sin copiar a data/, sin reseed, sin alertas)
  app.post("/api/ingest/preview", upload.single("file"), (req, res) => {
    let tmpPath = null;
    try {
      if (!req.file) return res.status(400).json({ ok: false, error: "No se recibió archivo" });
      tmpPath = req.file.path;
      const wb = loadWorkbook(tmpPath);
      if (!wb.sheets.Catalogo?.length) throw new Error("El Excel no contiene materiales en la hoja Catalogo");
      try { fs.unlinkSync(tmpPath); } catch {}
      const q = wb.quality || {};
      res.json({ ok: true, file: { name: req.file.originalname, size: req.file.size }, quality: q });
    } catch (e) {
      try { if (tmpPath) fs.unlinkSync(tmpPath); } catch {}
      res.status(400).json({ ok: false, error: e.message });
    }
  });

  app.post("/api/ingest/upload", upload.single("file"), (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ ok: false, error: "No se recibió archivo" });
      // also copy to data/ as latest (gitignored) for convenience
      const dest = path.join(DATA_DIR, req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_"));
      try { fs.copyFileSync(req.file.path, dest); } catch {}
      const status = loadFromPath(req.file.path);
      let alertsActivas = 0;
      try { alertsActivas = getInventoryAlerts("activa").length; } catch {}
      res.json({ ok: true, ...status, alerts_activas: alertsActivas });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
  });

  // ---- Job de carga con progreso observable por etapas (polling) ----
  const jobs = new Map();
  const JOB_STAGES = [
    { key: "recibido", label: "Archivo recibido" },
    { key: "lectura", label: "Lectura y mapeo de hojas" },
    { key: "base", label: "Construcción de base (RCA, forecast, bootstrap, backtest)" },
    { key: "seed", label: "Órdenes de compra del Excel" },
    { key: "validacion", label: "Validación inicial (snapshots y alertas)" },
    { key: "resumen", label: "Resumen de subida" },
  ];
  function setStage(job, key, status, detail) {
    if (status === "activa") for (const s of job.stages) if (s.status === "activa" && s.key !== key) s.status = "ok";
    const s = job.stages.find((x) => x.key === key);
    if (s) { s.status = status; if (detail) s.detail = detail; }
    job.updatedAt = new Date().toISOString();
  }

  app.post("/api/ingest/jobs", upload.single("file"), (req, res) => {
    const running = [...jobs.values()].find((j) => j.status === "running");
    if (running) { try { if (req.file?.path) fs.unlinkSync(req.file.path); } catch {} return res.status(409).json({ ok: false, error: `Ya hay una carga en curso (${running.id})` }); }
    if (!req.file) return res.status(400).json({ ok: false, error: "No se recibió archivo" });
    const job = {
      id: `JOB-${Date.now().toString(36).toUpperCase()}`,
      status: "running",
      file: { name: req.file.originalname, size: req.file.size },
      stages: JOB_STAGES.map((s) => ({ ...s, status: "pendiente", detail: "" })),
      quality: null, result: null, error: null,
      startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    jobs.set(job.id, job);
    while (jobs.size > 20) { const oldest = [...jobs.keys()].find((k) => jobs.get(k).status !== "running"); if (!oldest) break; jobs.delete(oldest); }
    res.status(202).json({ ok: true, jobId: job.id });
    (async () => {
      const tmpPath = req.file.path;
      const t0 = Date.now();
      try {
        setStage(job, "recibido", "ok", `Archivo ${job.file.name} (${Math.round(job.file.size / 1024)} KB) recibido`);
        const dest = path.join(DATA_DIR, req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_"));
        try { fs.copyFileSync(tmpPath, dest); } catch {}
        setStage(job, "lectura", "activa", "Leyendo el workbook…");
        const lecturaLines = [];
        const status = await loadFromPathAsync(dest, ({ stage, detail }) => {
          if (stage === "lectura") { lecturaLines.push(detail); setStage(job, stage, "activa", lecturaLines.join(" · ")); }
          else setStage(job, stage, "activa", detail);
        });
        for (const s of job.stages) if (s.status === "activa") s.status = "ok";
        job.quality = status.quality;
        let alertsActivas = 0;
        try { alertsActivas = getInventoryAlerts("activa").length; } catch {}
        const durationMs = Date.now() - t0;
        job.result = { counts: status.counts, alerts_activas: alertsActivas, durationMs, sourceName: status.sourceName };
        setStage(job, "resumen", "ok", `Carga aplicada en ${(durationMs / 1000).toFixed(1)} s · ${status.counts?.Catalogo ?? 0} materiales · ${alertsActivas} alertas activas`);
        job.status = "done";
      } catch (e) {
        job.status = "error"; job.error = e.message;
        const act = job.stages.find((s) => s.status === "activa");
        if (act) act.status = "error";
      } finally {
        try { fs.unlinkSync(tmpPath); } catch {}
        job.updatedAt = new Date().toISOString();
      }
    })();
  });

  app.get("/api/ingest/jobs/:id", (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) return res.status(404).json({ ok: false, error: "Job no encontrado" });
    res.json({ ok: true, job });
  });

  app.post("/api/demo/reset", (_req, res) => {
    try {
      const r = resetDemo();
      res.json(r);
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
  });

  app.get("/api/purchase-orders", (_req, res) => {
    try { res.json({ ok: true, orders: getOpenPOsEnriched() }); }
    catch (e) { res.status(400).json({ ok: false, error: e.message }); }
  });

  app.post("/api/purchase-orders", (req, res) => {
    try {
      const { id_material, cantidad, proveedor, fecha_prometida, origen, origen_compra, motivo, usuario, rol } = req.body || {};
      if (!id_material || !cantidad) return res.status(400).json({ ok: false, error: "id_material y cantidad son requeridos" });
      const id_oc = req.body.id_oc || `OC-RT-${Date.now().toString(36).toUpperCase()}`;
      if (dbGet(`SELECT 1 as x FROM purchase_orders WHERE id_oc=?`, [id_oc])) return res.status(400).json({ ok: false, error: `La OC ${id_oc} ya existe` });
      const emision = new Date().toISOString().slice(0,10);
      dbRun(`INSERT INTO purchase_orders (id_oc,id_material,id_proveedor,origen_compra,id_plan,fecha_emision,fecha_prometida,cantidad_ordenada,cantidad_recibida,precio_unitario_cop,estado,source)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        [id_oc, id_material, proveedor || null, origen_compra || origen || 'Recomendación IA', null, emision, fecha_prometida || null, Number(cantidad), 0, Number(req.body.precio_unitario_cop || 0), 'Abierta', 'runtime']);
      logAudit({ usuario: usuario||'planificador', rol: rol||'Planificador', accion:'CREAR_OC', entidad:'purchase_orders', entidad_id:id_oc, detalle:{ id_material, cantidad, motivo } });
      const val = revalidar(id_material, 'CREAR_OC');
      notif(['bodega'], 'OC_POR_RECIBIR', 'Nueva OC por recibir', `OC ${id_oc} creada por ${req.body.usuario||'Planificador'}: ${cantidad} uds. de ${id_material} (prometida ${fecha_prometida || 's/f'}).`, id_material, 'purchase_orders', id_oc);
      res.json({ ok: true, id_oc, alertas_generadas: val?.alertas_generadas || [], alertas_resueltas: val?.resueltas || [] });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
  });

  app.post("/api/purchase-orders/:id/receive", (req, res) => {
    try {
      const id = req.params.id;
      const oc = dbGet(`SELECT * FROM purchase_orders WHERE id_oc=?`, [id]);
      if (!oc) return res.status(404).json({ ok: false, error: "OC no encontrada" });
      if (oc.estado === 'Recibida') return res.status(400).json({ ok: false, error: "OC ya recibida" });
      const cantidad = req.body.cantidad != null ? Number(req.body.cantidad) : (Number(oc.cantidad_ordenada) - Number(oc.cantidad_recibida));
      if (cantidad <= 0) return res.status(400).json({ ok: false, error: "Cantidad inválida" });
      const fecha = new Date().toISOString().slice(0,10);
      const recibidaTotal = Number(oc.cantidad_recibida || 0) + cantidad;
      const estado = recibidaTotal >= Number(oc.cantidad_ordenada || 0) ? 'Recibida' : 'Abierta';
      dbRun(`UPDATE purchase_orders SET cantidad_recibida=?, fecha_recepcion=?, estado=?, lead_real_dias=CASE WHEN fecha_emision IS NOT NULL THEN CAST(julianday(?) - julianday(fecha_emision) AS INTEGER) ELSE lead_real_dias END WHERE id_oc=?`,
        [recibidaTotal, fecha, estado, fecha, id]);
      const recId = `RC-${Date.now().toString(36).toUpperCase()}`;
      dbRun(`INSERT INTO receipts (id,id_oc,id_material,cantidad,fecha_recepcion,usuario,notas) VALUES (?,?,?,?,?,?,?)`,
        [recId, id, oc.id_material, cantidad, fecha, req.body.usuario || 'bodega', req.body.notas || null]);
      logAudit({ usuario: req.body.usuario||'bodega', rol: req.body.rol||'Administrador de Bodega', accion:'RECEPCION_OC', entidad:'purchase_orders', entidad_id:id, detalle:{ cantidad, estado } });
      const val = revalidar(oc.id_material, 'RECEPCION_OC');
      notif(['planificador'], 'RECEPCION_OC', 'OC recibida', `Bodega recibió ${cantidad} uds. de ${oc.id_material} (OC ${id}, estado ${estado}). Stock y posición actualizados.`, oc.id_material, 'purchase_orders', id);
      res.json({ ok: true, estado, cantidad_recibida: recibidaTotal, alertas_generadas: val?.alertas_generadas || [], alertas_resueltas: val?.resueltas || [] });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
  });
}

