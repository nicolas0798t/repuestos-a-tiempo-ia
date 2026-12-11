import datetime as dt
import uuid

from sqlalchemy import Boolean, DateTime, Float, Integer, String, Text
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


def _id() -> str:
    return str(uuid.uuid4())


def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


class User(Base):
    __tablename__ = "users"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_id)
    username: Mapped[str] = mapped_column(String(80), unique=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    rol: Mapped[str] = mapped_column(String(30), nullable=False)  # bodega|mantenimiento|planificador|admin
    activo: Mapped[bool] = mapped_column(Boolean, default=True)
    creado_en: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class PurchaseOrder(Base):
    __tablename__ = "purchase_orders"
    id_oc: Mapped[str] = mapped_column(String(40), primary_key=True)
    id_material: Mapped[str] = mapped_column(String(30), nullable=False)
    id_proveedor: Mapped[str | None] = mapped_column(String(30))
    origen_compra: Mapped[str | None] = mapped_column(String(120))
    id_plan: Mapped[str | None] = mapped_column(String(30))
    fecha_emision: Mapped[str | None] = mapped_column(String(12))
    fecha_prometida: Mapped[str | None] = mapped_column(String(12))
    fecha_recepcion: Mapped[str | None] = mapped_column(String(12))
    cantidad_ordenada: Mapped[float] = mapped_column(Float, default=0)
    cantidad_recibida: Mapped[float] = mapped_column(Float, default=0)
    precio_unitario_cop: Mapped[float] = mapped_column(Float, default=0)
    lead_real_dias: Mapped[float | None] = mapped_column(Float)
    estado: Mapped[str] = mapped_column(String(20), default="Abierta")
    source: Mapped[str] = mapped_column(String(20), default="excel")
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class Reservation(Base):
    __tablename__ = "reservations"
    id: Mapped[str] = mapped_column(String(40), primary_key=True)
    id_material: Mapped[str] = mapped_column(String(30), nullable=False)
    cantidad: Mapped[float] = mapped_column(Float, nullable=False)
    ot: Mapped[str] = mapped_column(String(40), nullable=False)
    tipo_ot: Mapped[str | None] = mapped_column(String(40))
    solicitante: Mapped[str | None] = mapped_column(String(80))
    estado: Mapped[str] = mapped_column(String(20), default="reservado")
    fecha_reserva: Mapped[str | None] = mapped_column(String(30))
    fecha_despacho: Mapped[str | None] = mapped_column(String(30))
    fecha_cierre: Mapped[str | None] = mapped_column(String(30))
    cantidad_consumida: Mapped[float] = mapped_column(Float, default=0)
    notas: Mapped[str | None] = mapped_column(Text)


class Receipt(Base):
    __tablename__ = "receipts"
    id: Mapped[str] = mapped_column(String(40), primary_key=True)
    id_oc: Mapped[str | None] = mapped_column(String(40))
    id_material: Mapped[str] = mapped_column(String(30), nullable=False)
    cantidad: Mapped[float] = mapped_column(Float, nullable=False)
    fecha_recepcion: Mapped[str | None] = mapped_column(String(12))
    usuario: Mapped[str | None] = mapped_column(String(80))
    notas: Mapped[str | None] = mapped_column(Text)


class CycleCount(Base):
    __tablename__ = "cycle_counts"
    id: Mapped[str] = mapped_column(String(40), primary_key=True)
    id_material: Mapped[str] = mapped_column(String(30), nullable=False)
    stock_sistema: Mapped[float | None] = mapped_column(Float)
    stock_fisico_contado: Mapped[float | None] = mapped_column(Float)
    diferencia: Mapped[float | None] = mapped_column(Float)
    motivo: Mapped[str | None] = mapped_column(Text)
    usuario: Mapped[str | None] = mapped_column(String(80))
    fecha: Mapped[str | None] = mapped_column(String(30))


class CriticalityRequest(Base):
    __tablename__ = "criticality_requests"
    id: Mapped[str] = mapped_column(String(40), primary_key=True)
    id_material: Mapped[str] = mapped_column(String(30), nullable=False)
    clase_actual: Mapped[str | None] = mapped_column(String(5))
    clase_solicitada: Mapped[str | None] = mapped_column(String(5))
    motivo: Mapped[str | None] = mapped_column(Text)
    solicitante: Mapped[str | None] = mapped_column(String(80))
    estado: Mapped[str] = mapped_column(String(20), default="pendiente")
    fecha: Mapped[str | None] = mapped_column(String(30))
    fecha_resolucion: Mapped[str | None] = mapped_column(String(30))
    resolutor: Mapped[str | None] = mapped_column(String(80))


class InventoryAlert(Base):
    __tablename__ = "inventory_alerts"
    id: Mapped[str] = mapped_column(String(40), primary_key=True)
    id_material: Mapped[str] = mapped_column(String(30), nullable=False)
    tipo: Mapped[str] = mapped_column(String(40), nullable=False)
    titulo: Mapped[str] = mapped_column(Text, nullable=False)
    detalle: Mapped[str | None] = mapped_column(Text)
    severidad: Mapped[str] = mapped_column(String(20), default="alta")
    estado: Mapped[str] = mapped_column(String(20), default="activa")
    valor_anterior: Mapped[str | None] = mapped_column(String(60))
    valor_nuevo: Mapped[str | None] = mapped_column(String(60))
    accion: Mapped[str | None] = mapped_column(String(60))
    creada_en: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    resuelta_en: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    resuelta_por: Mapped[str | None] = mapped_column(String(80))


class InventorySnapshot(Base):
    __tablename__ = "inventory_snapshots"
    id_material: Mapped[str] = mapped_column(String(30), primary_key=True)
    stock_fisico: Mapped[float | None] = mapped_column(Float)
    stock_libre: Mapped[float | None] = mapped_column(Float)
    posicion_inventario: Mapped[float | None] = mapped_column(Float)
    posicion_neta: Mapped[float | None] = mapped_column(Float)
    pp_operativo: Mapped[float | None] = mapped_column(Float)
    sm_vigente: Mapped[float | None] = mapped_column(Float)
    score_criticidad: Mapped[float | None] = mapped_column(Float)
    nivel_criticidad: Mapped[str | None] = mapped_column(String(40))
    rank: Mapped[int | None] = mapped_column(Integer)
    updated_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)


class Notification(Base):
    __tablename__ = "notifications"
    id: Mapped[str] = mapped_column(String(40), primary_key=True)
    rol_destino: Mapped[str] = mapped_column(String(30), nullable=False)
    tipo: Mapped[str] = mapped_column(String(50), nullable=False)
    titulo: Mapped[str] = mapped_column(Text, nullable=False)
    mensaje: Mapped[str | None] = mapped_column(Text)
    id_material: Mapped[str | None] = mapped_column(String(30))
    clase: Mapped[str | None] = mapped_column(String(5))
    nivel_criticidad: Mapped[int | None] = mapped_column(Integer)
    score: Mapped[float | None] = mapped_column(Float)
    severidad: Mapped[str] = mapped_column(String(20), default="info")
    entidad: Mapped[str | None] = mapped_column(String(60))
    entidad_id: Mapped[str | None] = mapped_column(String(60))
    leida: Mapped[bool] = mapped_column(Boolean, default=False)
    creada_en: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    leida_en: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))


class AuditLog(Base):
    __tablename__ = "audit_log"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    fecha: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    usuario: Mapped[str | None] = mapped_column(String(80))
    rol: Mapped[str | None] = mapped_column(String(40))
    accion: Mapped[str] = mapped_column(String(60), nullable=False)
    entidad: Mapped[str | None] = mapped_column(String(60))
    entidad_id: Mapped[str | None] = mapped_column(String(60))
    detalle: Mapped[str | None] = mapped_column(Text)
