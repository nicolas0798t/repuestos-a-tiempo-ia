import express from "express";
import cors from "cors";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { initDb } from "./db/sqlite.js";
import { registerIngestRoutes } from "./routes/ingest.js";
import { registerAnalyticsRoutes } from "./routes/analytics.js";
import { registerOpsRoutes } from "./routes/ops.js";
import { registerPlansRoutes } from "./routes/plans.js";
import { tryLoadDefault, getStatus } from "./engine/store.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.join(ROOT, "data");
const FRONT_DIST = path.join(ROOT, "frontend", "dist");

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

initDb();

const app = express();
app.use(cors());
app.use(express.json({ limit: "10mb" }));

app.get("/api/health", (_req, res) => res.json({ ok: true, service: "repuestos-a-tiempo-ia", ts: new Date().toISOString() }));

registerIngestRoutes(app);
registerAnalyticsRoutes(app);
registerOpsRoutes(app);
registerPlansRoutes(app);

// combined status endpoint
app.get("/api/bootstrap", (_req, res) => {
  res.json({ ok: true, ...getStatus() });
});

// serve frontend build (single-service deploy)
if (fs.existsSync(FRONT_DIST)) {
  app.use(express.static(FRONT_DIST));
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api")) return next();
    res.sendFile(path.join(FRONT_DIST, "index.html"));
  });
} else {
  app.get("/", (_req, res) => {
    res.type("text").send("API activa. En desarrollo use `npm run dev` (frontend en :5173). En producción ejecute `npm run build` y luego `npm start`.");
  });
}

const PORT = Number(process.env.PORT || 4000);
app.listen(PORT, () => {
  console.log(`[backend] escuchando en http://localhost:${PORT}`);
  // auto-load default excel if present
  try {
    const r = tryLoadDefault();
    if (r?.loaded) console.log(`[backend] Excel cargado: ${r.source} (${r.quality?.rows_read ? JSON.stringify(r.quality.rows_read) : ""})`);
    else console.log(`[backend] Sin carga automática: ${r?.message || r?.error || "suba el Excel desde la UI"}`);
  } catch (e) {
    console.warn("[backend] No se pudo cargar Excel por defecto:", e.message);
  }
});

