import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..", "..");
const DATA_DIR = path.join(ROOT, "data");
const DB_PATH = path.join(DATA_DIR, "runtime.db");

let db;

export function getDataDir() { return DATA_DIR; }
export function getDb() {
  if (!db) throw new Error("DB not initialized");
  return db;
}

export function initDb() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  db = new DatabaseSync(DB_PATH);
  db.exec("PRAGMA journal_mode=WAL;");
  db.exec("PRAGMA foreign_keys=ON;");
  migrate();
  return db;
}

function migrate() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT
    );
    CREATE TABLE IF NOT EXISTS purchase_orders (
      id_oc TEXT PRIMARY KEY,
      id_material TEXT NOT NULL,
      id_proveedor TEXT,
      origen_compra TEXT,
      id_plan TEXT,
      fecha_emision TEXT,
      fecha_prometida TEXT,
      fecha_recepcion TEXT,
      cantidad_ordenada REAL DEFAULT 0,
      cantidad_recibida REAL DEFAULT 0,
      precio_unitario_cop REAL DEFAULT 0,
      lead_real_dias REAL,
      estado TEXT DEFAULT 'Abierta',
      source TEXT DEFAULT 'excel',
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS reservations (
      id TEXT PRIMARY KEY,
      id_material TEXT NOT NULL,
      cantidad REAL NOT NULL,
      ot TEXT NOT NULL,
      tipo_ot TEXT,
      solicitante TEXT,
      estado TEXT DEFAULT 'reservado',
      fecha_reserva TEXT DEFAULT (datetime('now')),
      fecha_despacho TEXT,
      fecha_cierre TEXT,
      cantidad_consumida REAL DEFAULT 0,
      notas TEXT
    );
    CREATE TABLE IF NOT EXISTS receipts (
      id TEXT PRIMARY KEY,
      id_oc TEXT,
      id_material TEXT NOT NULL,
      cantidad REAL NOT NULL,
      fecha_recepcion TEXT DEFAULT (datetime('now')),
      usuario TEXT,
      notas TEXT
    );
    CREATE TABLE IF NOT EXISTS cycle_counts (
      id TEXT PRIMARY KEY,
      id_material TEXT NOT NULL,
      stock_sistema REAL,
      stock_fisico_contado REAL,
      diferencia REAL,
      motivo TEXT,
      usuario TEXT,
      fecha TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS criticality_requests (
      id TEXT PRIMARY KEY,
      id_material TEXT NOT NULL,
      clase_actual TEXT,
      clase_solicitada TEXT,
      motivo TEXT,
      solicitante TEXT,
      estado TEXT DEFAULT 'pendiente',
      fecha TEXT DEFAULT (datetime('now')),
      fecha_resolucion TEXT,
      resolutor TEXT
    );
    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fecha TEXT DEFAULT (datetime('now')),
      usuario TEXT,
      rol TEXT,
      accion TEXT,
      entidad TEXT,
      entidad_id TEXT,
      detalle TEXT
    );
    CREATE TABLE IF NOT EXISTS config (
      key TEXT PRIMARY KEY,
      value TEXT
    );
    CREATE TABLE IF NOT EXISTS inventory_alerts (
      id TEXT PRIMARY KEY,
      id_material TEXT NOT NULL,
      tipo TEXT NOT NULL,
      titulo TEXT NOT NULL,
      detalle TEXT,
      severidad TEXT DEFAULT 'alta',
      estado TEXT DEFAULT 'activa',
      valor_anterior TEXT,
      valor_nuevo TEXT,
      accion TEXT,
      creada_en TEXT DEFAULT (datetime('now')),
      resuelta_en TEXT,
      resuelta_por TEXT
    );
    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      rol_destino TEXT NOT NULL,
      tipo TEXT NOT NULL,
      titulo TEXT NOT NULL,
      mensaje TEXT,
      id_material TEXT,
      clase TEXT,
      nivel_criticidad INTEGER,
      score REAL,
      severidad TEXT DEFAULT 'info',
      entidad TEXT,
      entidad_id TEXT,
      leida INTEGER DEFAULT 0,
      creada_en TEXT DEFAULT (datetime('now')),
      leida_en TEXT
    );
    CREATE TABLE IF NOT EXISTS inventory_snapshots (
      id_material TEXT PRIMARY KEY,
      stock_fisico REAL,
      stock_libre REAL,
      posicion_inventario REAL,
      posicion_neta REAL,
      pp_operativo REAL,
      sm_vigente REAL,
      score_criticidad REAL,
      nivel_criticidad TEXT,
      rank INTEGER,
      updated_at TEXT DEFAULT (datetime('now'))
    );
  `);
}

export function dbAll(sql, params = []) { return getDb().prepare(sql).all(...params); }
export function dbGet(sql, params = []) { return getDb().prepare(sql).get(...params); }
export function dbRun(sql, params = []) { return getDb().prepare(sql).run(...params); }

export function logAudit({ usuario = "sistema", rol = "sistema", accion, entidad, entidad_id, detalle }) {
  dbRun(
    `INSERT INTO audit_log(usuario,rol,accion,entidad,entidad_id,detalle) VALUES(?,?,?,?,?,?)`,
    [usuario, rol, accion, entidad, entidad_id ?? null, typeof detalle === "string" ? detalle : JSON.stringify(detalle ?? null)]
  );
}

export function getConfig(key, fallback = null) {
  const row = dbGet(`SELECT value FROM config WHERE key=?`, [key]);
  if (!row) return fallback;
  try { return JSON.parse(row.value); } catch { return row.value; }
}
export function setConfig(key, value) {
  dbRun(`INSERT INTO config(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, [key, JSON.stringify(value)]);
}

export function resetRuntimeData() {
  db.exec(`
    DELETE FROM purchase_orders;
    DELETE FROM reservations;
    DELETE FROM receipts;
    DELETE FROM cycle_counts;
    DELETE FROM criticality_requests;
    DELETE FROM audit_log;
    DELETE FROM inventory_alerts;
    DELETE FROM inventory_snapshots;
    DELETE FROM notifications;
  `);
}

export function seedPurchaseOrdersFromExcel(compras = []) {
  // Reemplaza siempre las OC sembradas del Excel anterior (las runtime se conservan),
  // para que una recarga con otro workbook no deje OCs obsoletas ni doble conteo.
  dbRun(`DELETE FROM purchase_orders WHERE source='excel'`);
  const stmt = getDb().prepare(`INSERT OR REPLACE INTO purchase_orders
    (id_oc,id_material,id_proveedor,origen_compra,id_plan,fecha_emision,fecha_prometida,fecha_recepcion,cantidad_ordenada,cantidad_recibida,precio_unitario_cop,lead_real_dias,estado,source)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  let count = 0;
  const insertMany = getDb().prepare("BEGIN");
  const commit = getDb().prepare("COMMIT");
  insertMany.run();
  try {
    for (const c of compras) {
      stmt.run(
        c.id_oc, c.id_material, c.id_proveedor ?? null, c.origen_compra ?? null, c.id_plan ?? null,
        c.fecha_emision ?? null, c.fecha_prometida ?? null, c.fecha_recepcion ?? null,
        Number(c.cantidad_ordenada || 0), Number(c.cantidad_recibida || 0), Number(c.precio_unitario_cop || 0),
        c.lead_real_dias == null ? null : Number(c.lead_real_dias),
        c.estado || "Abierta",
        "excel"
      );
      count++;
    }
    commit.run();
  } catch (e) {
    try { getDb().prepare("ROLLBACK").run(); } catch {}
    throw e;
  }
  return { seeded: true, count };
}

export function ensureSeeded(compras) {
  const row = dbGet(`SELECT COUNT(*) as c FROM purchase_orders`);
  if (!row || row.c === 0) return seedPurchaseOrdersFromExcel(compras);
  return { seeded: false, count: row.c };
}

export function getDbPath() { return DB_PATH; }
