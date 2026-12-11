"""Flujos Prefect (diario/mensual). Si Prefect no está instalado, las
funciones core siguen siendo ejecutables como tareas planas desde CLI:
    python -m flows.flows daily_validation
    python -m flows.flows monthly_forecast
"""
import sys
import time

try:
    from prefect import flow, task
    HAS_PREFECT = True
except Exception:  # pragma: no cover
    HAS_PREFECT = False

    def task(fn=None, **kw):
        return fn if fn else (lambda f: f)

    def flow(fn=None, **kw):
        return fn if fn else (lambda f: f)


def _bootstrap():
    import os
    if not os.environ.get("DATABASE_URL"):
        os.environ["DATABASE_URL"] = "sqlite:///./backend_py.db"
    from app.db.session import SessionLocal, init_db
    from app.services import store
    init_db()
    db = SessionLocal()
    if not store.state["loaded"]:
        store.try_load_default(db)
    return db, store


@task(name="validacion-diaria")
def daily_validation_task():
    db, store = _bootstrap()
    try:
        r = store.validar_inventario(db, None, "PREFECT_DAILY")
        print(f"[daily] validados={r['validados']} generadas={len(r['alertas_generadas'])} resueltas={len(r['resueltas'])}")
        return r
    finally:
        db.close()


@task(name="pronostico-mensual")
def monthly_forecast_task():
    db, store = _bootstrap()
    try:
        comp = store.get_computed(db)
        agg = comp["backtest"]
        print(f"[monthly] backtest={agg}")
        # Registro opcional en MLflow (no-op si no hay servidor/paquete)
        try:
            import mlflow
            from app.core.config import settings
            if settings.mlflow_tracking_uri:
                mlflow.set_tracking_uri(settings.mlflow_tracking_uri)
            with mlflow.start_run(run_name=f"monthly-forecast-{int(time.time())}"):
                mlflow.log_params({"model_version": settings.model_version, "materials": comp["kpis"]["total_materiales"] if comp["kpis"] else 0})
                for k in ("mae_referencia", "mae_ia", "wape_referencia", "wape_ia", "mejora_pct"):
                    if agg.get(k) is not None:
                        mlflow.log_metric(k, float(agg[k]))
            print("[monthly] registrado en MLflow")
        except Exception as e:
            print(f"[monthly] MLflow omitido: {e}")
        return agg
    finally:
        db.close()


@flow(name="daily-validation", log_prints=True)
def daily_validation():
    return daily_validation_task()


@flow(name="monthly-forecast", log_prints=True)
def monthly_forecast():
    return monthly_forecast_task()


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "daily_validation"
    if cmd == "monthly_forecast":
        monthly_forecast()
    else:
        daily_validation()
