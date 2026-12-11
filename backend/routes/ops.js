import { dbAll, dbGet, dbRun, logAudit } from "../db/sqlite.js";
import { getLiveInventoryMap, getComputed, validarMaterial, notificarEvento } from "../engine/store.js";

function revalidar(idMaterial, accion) { try { return validarMaterial(idMaterial, accion); } catch (e) { console.warn("[validar]", e.message); return null; } }
function notif(roles, tipo, titulo, mensaje, idMaterial, entidad, entidadId) { try { return notificarEvento(roles, tipo, titulo, mensaje, idMaterial, entidad, entidadId); } catch (e) { console.warn("[notif]", e.message); return []; } }

export function registerOpsRoutes(app) {
  // Reservations
  app.get("/api/reservations", (req, res) => {
    try {
      const { estado } = req.query;
      let rows = dbAll(`SELECT * FROM reservations ORDER BY fecha_reserva DESC`);
      const comp = getComputedSafe();
      const byId = new Map((comp?.materials||[]).map(m=>[m.id_material,m]));
      rows = rows.map(r => ({...r, descripcion: byId.get(r.id_material)?.descripcion, unidad: byId.get(r.id_material)?.unidad, clase: byId.get(r.id_material)?.clase }));
      if (estado) rows = rows.filter(r => r.estado === estado);
      res.json({ ok: true, reservations: rows });
    } catch (e) { res.status(400).json({ ok:false, error:e.message }); }
  });

  app.post("/api/reservations", (req, res) => {
    try {
      const { id_material, cantidad, ot, tipo_ot, solicitante, rol } = req.body || {};
      if (!id_material || !cantidad || !ot) return res.status(400).json({ ok:false, error:"id_material, cantidad y ot son requeridos" });
      const inv = getLiveInventoryMap().get(id_material);
      if (!inv) return res.status(404).json({ ok:false, error:"Material no encontrado" });
      const qty = Number(cantidad);
      if (qty <= 0) return res.status(400).json({ ok:false, error:"Cantidad debe ser > 0" });
      if (qty > inv.stock_libre) return res.status(400).json({ ok:false, error:`Stock libre insuficiente (${inv.stock_libre}). Disponible real = stock_fisico(${inv.stock_fisico}) - reservado_ot(${inv.reservado_ot}).` });
      const id = `RSV-${Date.now().toString(36).toUpperCase()}`;
      dbRun(`INSERT INTO reservations (id,id_material,cantidad,ot,tipo_ot,solicitante,estado,cantidad_consumida) VALUES (?,?,?,?,?,?,?,?)`,
        [id, id_material, qty, String(ot), tipo_ot || 'Preventivo', solicitante || 'mantenimiento', 'reservado', 0]);
      logAudit({ usuario: solicitante||'mantenimiento', rol: rol||'Responsable Mantenimiento', accion:'RESERVAR_OT', entidad:'reservations', entidad_id:id, detalle:{ id_material, cantidad:qty, ot, tipo_ot } });
      const val = revalidar(id_material, 'RESERVAR_OT');
      notif(['bodega'], 'RESERVA_PENDIENTE', 'Reserva pendiente de despacho', `${solicitante||'Mantenimiento'} reservó ${qty} ${inv.unidad||''} de ${inv.descripcion||id_material} para la OT ${ot}.`, id_material, 'reservations', id);
      res.json({ ok:true, id, stock_libre_restante: inv.stock_libre - qty, alertas_generadas: val?.alertas_generadas || [] });
    } catch (e) { res.status(400).json({ ok:false, error:e.message }); }
  });

  app.post("/api/reservations/:id/dispatch", (req, res) => {
    try {
      const r = dbGet(`SELECT * FROM reservations WHERE id=?`, [req.params.id]);
      if (!r) return res.status(404).json({ ok:false, error:"Reserva no encontrada" });
      if (r.estado !== 'reservado') return res.status(400).json({ ok:false, error:`Reserva en estado ${r.estado}` });
      // Dispatch: mark as physically delivered. We set cantidad_consumida=cantidad to deduct from stock_fisico in live calc.
      // Reserved_ot active is computed as (cantidad - cantidad_consumida) for reservado/despachado, so it becomes 0.
      dbRun(`UPDATE reservations SET estado='despachado', fecha_despacho=datetime('now'), cantidad_consumida=? WHERE id=?`, [Number(r.cantidad), r.id]);
      logAudit({ usuario: req.body.usuario||'bodega', rol: req.body.rol||'Administrador de Bodega', accion:'DESPACHO_RESERVA', entidad:'reservations', entidad_id:r.id, detalle:{ id_material:r.id_material, cantidad:r.cantidad, ot:r.ot } });
      const val = revalidar(r.id_material, 'DESPACHO_RESERVA');
      notif(['mantenimiento'], 'DESPACHO', 'Material despachado', `Bodega entregó ${r.cantidad} uds. de ${r.id_material} para la OT ${r.ot}.`, r.id_material, 'reservations', r.id);
      res.json({ ok:true, alertas_generadas: val?.alertas_generadas || [] });
    } catch (e) { res.status(400).json({ ok:false, error:e.message }); }
  });

  app.post("/api/reservations/:id/close", (req, res) => {
    try {
      const r = dbGet(`SELECT * FROM reservations WHERE id=?`, [req.params.id]);
      if (!r) return res.status(404).json({ ok:false, error:"Reserva no encontrada" });
      if (r.estado === 'cerrado') return res.status(400).json({ ok:false, error:"Reserva ya cerrada" });
      if (r.estado === 'reservado') return res.status(400).json({ ok:false, error:"Debe despacharse por bodega antes de cerrar consumo" });
      const consumida = req.body.cantidad_consumida != null ? Number(req.body.cantidad_consumida) : Number(r.cantidad);
      if (consumida < 0 || consumida > Number(r.cantidad)) return res.status(400).json({ ok:false, error:"Cantidad consumida inválida" });
      const devuelto = Number(r.cantidad) - consumida;
      dbRun(`UPDATE reservations SET estado='cerrado', fecha_cierre=datetime('now'), cantidad_consumida=?, notas=? WHERE id=?`,
        [consumida, req.body.notas || null, r.id]);
      logAudit({ usuario: req.body.usuario||'mantenimiento', rol: req.body.rol||'Responsable Mantenimiento', accion:'CIERRE_OT_CONSUMO', entidad:'reservations', entidad_id:r.id, detalle:{ id_material:r.id_material, reservada:r.cantidad, consumida, devuelto } });
      const val = revalidar(r.id_material, 'CIERRE_OT_CONSUMO');
      notif(['planificador'], 'CIERRE_CONSUMO', 'Consumo real registrado', `OT ${r.ot}: consumidas ${consumida} uds. de ${r.id_material}; devueltas ${devuelto} al stock libre.`, r.id_material, 'reservations', r.id);
      res.json({ ok:true, devuelto, alertas_generadas: val?.alertas_generadas || [], alertas_resueltas: val?.resueltas || [] });
    } catch (e) { res.status(400).json({ ok:false, error:e.message }); }
  });

  // Cycle counts
  app.get("/api/cycle-counts", (_req, res) => {
    try {
      const rows = dbAll(`SELECT * FROM cycle_counts ORDER BY fecha DESC LIMIT 200`);
      const comp = getComputedSafe();
      const byId = new Map((comp?.materials||[]).map(m=>[m.id_material,m]));
      res.json({ ok:true, counts: rows.map(r=>({...r, descripcion: byId.get(r.id_material)?.descripcion, unidad: byId.get(r.id_material)?.unidad })) });
    } catch (e) { res.status(400).json({ ok:false, error:e.message }); }
  });

  app.post("/api/cycle-counts", (req, res) => {
    try {
      const { id_material, stock_fisico_contado, motivo, usuario, rol } = req.body || {};
      if (!id_material || stock_fisico_contado == null || !motivo) return res.status(400).json({ ok:false, error:"id_material, stock_fisico_contado y motivo son requeridos" });
      const inv = getLiveInventoryMap().get(id_material);
      if (!inv) return res.status(404).json({ ok:false, error:"Material no encontrado" });
      const contado = Number(stock_fisico_contado);
      const sistema = inv.stock_fisico;
      const diferencia = contado - (Number(inv.stock_base||0) + Number(inv.recibido||0) - Number(inv.despachado||0));
      const id = `CC-${Date.now().toString(36).toUpperCase()}`;
      dbRun(`INSERT INTO cycle_counts (id,id_material,stock_sistema,stock_fisico_contado,diferencia,motivo,usuario) VALUES (?,?,?,?,?,?,?)`,
        [id, id_material, sistema, contado, diferencia, String(motivo), usuario||'bodega']);
      logAudit({ usuario: usuario||'bodega', rol: rol||'Administrador de Bodega', accion:'CONTEO_CICLICO', entidad:'cycle_counts', entidad_id:id, detalle:{ id_material, stock_sistema:sistema, contado, diferencia, motivo } });
      const val = revalidar(id_material, 'CONTEO_CICLICO');
      if (diferencia !== 0) notif(['planificador'], 'AJUSTE_INVENTARIO', 'Ajuste de inventario', `Conteo cíclico en ${id_material}: sistema ${sistema} → contado ${contado} (diferencia ${diferencia}). Motivo: ${motivo}`, id_material, 'cycle_counts', id);
      res.json({ ok:true, id, diferencia, stock_nuevo: contado, alertas_generadas: val?.alertas_generadas || [], alertas_resueltas: val?.resueltas || [] });
    } catch (e) { res.status(400).json({ ok:false, error:e.message }); }
  });

  // Criticality change requests
  app.get("/api/criticality-requests", (_req, res) => {
    try {
      const rows = dbAll(`SELECT * FROM criticality_requests ORDER BY fecha DESC`);
      const comp = getComputedSafe();
      const byId = new Map((comp?.materials||[]).map(m=>[m.id_material,m]));
      res.json({ ok:true, requests: rows.map(r=>({...r, descripcion: byId.get(r.id_material)?.descripcion })) });
    } catch (e) { res.status(400).json({ ok:false, error:e.message }); }
  });
  app.post("/api/criticality-requests", (req, res) => {
    try {
      const { id_material, clase_solicitada, motivo, solicitante, rol } = req.body || {};
      if (!id_material || !clase_solicitada || !motivo) return res.status(400).json({ ok:false, error:"id_material, clase_solicitada y motivo requeridos" });
      const comp = getComputedSafe();
      const mat = comp?.materials?.find(m=>m.id_material===id_material);
      const id = `CR-${Date.now().toString(36).toUpperCase()}`;
      dbRun(`INSERT INTO criticality_requests (id,id_material,clase_actual,clase_solicitada,motivo,solicitante,estado) VALUES (?,?,?,?,?,?,?)`,
        [id, id_material, mat?.clase || null, String(clase_solicitada).toUpperCase(), String(motivo), solicitante||'mantenimiento', 'pendiente']);
      logAudit({ usuario: solicitante||'mantenimiento', rol: rol||'Responsable Mantenimiento', accion:'SOLICITUD_CAMBIO_CRITICIDAD', entidad:'criticality_requests', entidad_id:id, detalle:{ id_material, clase_actual:mat?.clase, clase_solicitada, motivo } });
      notif(['planificador'], 'SOLICITUD_CRITICIDAD', 'Solicitud de cambio de criticidad', `${solicitante||'Mantenimiento'} solicita clase ${String(clase_solicitada).toUpperCase()} para ${id_material} (actual ${mat?.clase||'-'}): ${motivo}`, id_material, 'criticality_requests', id);
      res.json({ ok:true, id, estado:'pendiente', note:'Solicitud registrada. Requiere validación técnica humana; no se aplica automáticamente.' });
    } catch (e) { res.status(400).json({ ok:false, error:e.message }); }
  });
  app.post("/api/criticality-requests/:id/resolve", (req, res) => {
    try {
      const { estado, resolutor, rol } = req.body || {};
      if (!['aprobada','rechazada'].includes(estado)) return res.status(400).json({ ok:false, error:"estado debe ser aprobada o rechazada" });
      dbRun(`UPDATE criticality_requests SET estado=?, fecha_resolucion=datetime('now'), resolutor=? WHERE id=?`, [estado, resolutor||'planificador', req.params.id]);
      logAudit({ usuario: resolutor||'planificador', rol: rol||'Planificador', accion:'RESOLVER_CAMBIO_CRITICIDAD', entidad:'criticality_requests', entidad_id:req.params.id, detalle:{ estado } });
      const solReq = dbGet(`SELECT * FROM criticality_requests WHERE id=?`, [req.params.id]);
      if (solReq?.id_material) notif(['mantenimiento'], 'RESOLUCION_CRITICIDAD', `Solicitud de criticidad ${estado}`, `El Planificador ${estado} el cambio de clase para ${solReq.id_material} (solicitada ${solReq.clase_solicitada}).`, solReq.id_material, 'criticality_requests', req.params.id);
      res.json({ ok:true });
    } catch (e) { res.status(400).json({ ok:false, error:e.message }); }
  });

  app.get("/api/audit", (_req, res) => {
    try { res.json({ ok:true, events: dbAll(`SELECT * FROM audit_log ORDER BY id DESC LIMIT 300`) }); }
    catch (e) { res.status(400).json({ ok:false, error:e.message }); }
  });
}

function getComputedSafe(){ try { return getComputed(); } catch { return null; } }

