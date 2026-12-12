import time
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from prometheus_client import CONTENT_TYPE_LATEST, Counter, Histogram, generate_latest

from app.api.routes import router
from app.core.config import settings
from app.core.logging import configure_logging, get_logger
from app.core.security import hash_password
from app.db.models import User
from app.db.session import SessionLocal, init_db
from app.services import store

log = get_logger("api")

REQUEST_COUNT = Counter("http_requests_total", "Total HTTP requests", ["method", "path", "status"])
REQUEST_LATENCY = Histogram("http_request_duration_seconds", "HTTP request latency", ["method", "path"])


@asynccontextmanager
async def lifespan(app: FastAPI):
    configure_logging(settings.log_level)
    init_db()
    db = SessionLocal()
    try:
        if db.query(User).count() == 0:
            seed_users = [
                (settings.admin_username, settings.admin_password, "admin"),
                ("bodega", "bodega123", "bodega"),
                ("mantenimiento", "mantenimiento123", "mantenimiento"),
                ("planificador", "planificador123", "planificador"),
            ]
            for uname, pwd, rol in seed_users:
                db.add(User(username=uname, password_hash=hash_password(pwd), rol=rol))
            db.commit()
            log.info("users_seed", users=[u for u, _, _ in seed_users])
    finally:
        db.close()
    try:
        r = store.try_load_default(db=SessionLocal())
        log.info("excel_cargado", loaded=r.get("loaded"), source=r.get("source") or r.get("sourceName"))
    except Exception as e:
        log.warning("excel_no_cargado", error=str(e))
    yield


app = FastAPI(title="Repuestos a Tiempo IA — Backend Python", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware, allow_origins=["*"], allow_credentials=True,
    allow_methods=["*"], allow_headers=["*"],
)
app.include_router(router)


@app.middleware("http")
async def observability(request: Request, call_next):
    start = time.perf_counter()
    response = await call_next(request)
    dur = time.perf_counter() - start
    path = request.url.path
    REQUEST_COUNT.labels(method=request.method, path=path, status=str(response.status_code)).inc()
    REQUEST_LATENCY.labels(method=request.method, path=path).observe(dur)
    return response


@app.get("/metrics")
def metrics():
    return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)
