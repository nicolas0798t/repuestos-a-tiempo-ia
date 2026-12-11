# Backend Python — Repuestos a Tiempo IA (on-premise)

Backend **on-premise, sin nube**, en Python. Portea el contrato API y las reglas del backend Node actual (mismo Excel del reto, mismas fórmulas RCA/PP/SM, criticidad U/D/P/S, pronóstico intermitente, bootstrap, backtest, alertas por snapshot y notificaciones entre roles), sumando lo que el cliente exige: **PostgreSQL, autenticación con roles (RBAC), orquestación con Prefect, versionado Git + MLflow, Docker con rollback por tag de imagen/modelo, y monitoreo Prometheus + Grafana**.

> La base de datos del reto es **sintética**: no apta para decisiones operativas reales. Sin costos inventados (almacenamiento, paradas, HSE).

## Stack

| Capa | Tecnología |
|---|---|
| Lenguaje / API | Python 3.12 · FastAPI · Pydantic v2 |
| Datos | PostgreSQL 16 (SQLAlchemy 2 + Alembic) · SQLite solo en desarrollo/tests |
| Analítica | statsforecast (experimentos), statsmodels, scikit-learn, LightGBM (experimento), jerárquico (reserva fase 2); motor determinista con numpy/pandas para paridad |
| Orquestación | Prefect 2 (flujos diario/mensual, despliegues en `flows/`) |
| Versionado | Git (código) · MLflow (experimentos/modelos por corrida mensual) · imágenes Docker etiquetadas `semver+sha` |
| Despliegue | Docker Compose on-premise (API, Postgres, Prefect, Prometheus, Grafana, Metabase profile `bi`) |
| Observabilidad | Prometheus `/metrics` · Grafana aprovisionado · logs JSON estructurados (structlog) con `usuario/rol/material` |
| Seguridad | JWT + RBAC por rol, contraseñas PBKDF2, `.env` fuera de Git, cifrado en reposo a nivel de volumen/PG del cliente, minimización de datos personales (Ley 1581): sin datos de contacto en el dataset, hashes de contraseñas, retención de auditoría configurable |

## Ejecución local (sin Docker)

```powershell
cd backend-py
python -m venv .venv; .\.venv\Scripts\Activate.ps1
pip install -e ".[dev]"
$env:DATABASE_URL="sqlite:///./backend_py.db"
$env:DATA_DIR="../data"          # Excel del reto (mismo ./data del proyecto)
$env:AUTH_ENABLED="false"        # true en producción (Compose lo activa)
uvicorn app.main:app --port 8000
# API: http://localhost:8000/api/health · Métricas: http://localhost:8000/metrics
```

## Despliegue on-premise (Compose)

```bash
cp .env.example .env   # ajustar secretos y contraseñas
docker compose up -d --build
docker compose --profile bi up -d     # + Metabase (puerto 3001)
docker compose --profile flows up -d  # + agente Prefect (ejecución manual de flujos)
```

Servicios: `api` :8000 · `postgres` :5432 · `prefect-server` :4200 · `prometheus` :9090 · `grafana` :3000 (datasource Prometheus y dashboard de latencia/throughput aprovisionados) · `metabase` :3001 (solo con profile `bi`; conectar con usuario de **solo lectura**).

**Respaldo y rollback** (`infra/backup.sh`):
- Respaldo: `./infra/backup.sh` → `pg_dump` comprimido con timestamp.
- Restaurar: pipe del `.sql.gz` a `psql` (comando impreso por el script).
- Rollback de aplicación: `IMG_TAG=<tag-anterior> docker compose up -d api`.
- Rollback de modelo: fijar `MODEL_VERSION` a la versión anterior registrada en MLflow y re-ejecutar el flujo mensual.

## API (paridad con el backend Node)

Mismas rutas y semántica: `health/status/bootstrap`, ingesta (`preview` sin mutar, `upload`, **jobs** `POST /ingest/jobs` + `GET /ingest/jobs/{id}` con etapas observables, `load-default`, `demo/reset`), `purchase-orders` (+`receive`), `kpis/materials(+detalle)/correlation/recommendations/optimizer/backtest/plans/dashboard`, `inventory-alerts` (+resolve, `inventory/validate`), `notifications` (lista/unread/read/read-all por rol), `reservations` (create/dispatch/close), `cycle-counts`, `criticality-requests` (+resolve), `audit`, y nuevo `auth/login` + `auth/me`.

**RBAC (solo si `AUTH_ENABLED=true`):** Bodega → recepción, despachos, conteos, carga de datos, resolver alertas; Mantenimiento → reservas, cierre de consumo, solicitudes de criticidad; Planificador → crear OC, resolver solicitudes, validar inventario; Admin → todo, usuarios (`/api/auth/*`) y reset. Sin token → 401; rol sin permiso → 403. Con `AUTH_ENABLED=false` (desarrollo) la API responde igual que el Node para compatibilidad del frontend actual.

> Nota de migración del frontend: cuando `AUTH_ENABLED=true`, el frontend debe enviar `Authorization: Bearer <token>` (login en `/api/auth/login`). Sin ese cambio, usar `AUTH_ENABLED=false` en el entorno de demo.

## Motor analítico (idéntico en reglas al Node)

- **Clases A–E desde `Catalogo`** (nunca recalculadas). A/B/C por PP/SM; D/E por plan (sin PP/SM, con compras asociadas vía `id_plan`).
- **RCA/PP/SM**: fórmulas del instructivo (año 360 días; SM = máx(PP, ⌈RCA×horizonte⌉); horizonte por material según `Parametros` o forzado 1/2 años).
- **Posición del ejercicio** = físico + OC abiertas; **posición neta** = esa posición − reservado OT. Gatillo: posición ≤ PP → sugerir SM − posición.
- **Pronóstico**: SBA/TSB (obsolescencia p<0.08) o promedio suave según ADI/CV², siempre sobre **demanda**; bootstrap de Willemain (1500) → ROP_IA p90 y P(quiebre); backtest dic-2021→nov-2025 vs dic-2025→nov-2026 con **MAE y WAPE**, sin fuga. Resultado conocido: el método IA **no** supera a la referencia (−8.2 %): se declara, no se maquilla.
- **Criticidad** U/D/P/S 0–100 con pesos configurables; **correlación** Pearson 12×12; **mochila** exacta bajo presupuesto.
- **Alertas/notificaciones:** tras cada movimiento que afecta inventario se recalcula y se compara contra snapshot: cruces BAJO_PP / SIN_STOCK_* / SOBRE_MAXIMO / escalamiento de criticidad / entrada al Top-10 generan alertas persistentes y notificaciones al rol destino, con severidad según el nivel de criticidad del material.

## Orquestación (Prefect)

- `daily_validation`: revalida inventario completo (alertas + notificaciones del día). Cron sugerido: diario 02:00 — ver `flows/flows.py` y despliegues con `prefect.yaml` (se genera al desplegar; en el agente `flows` la imagen trae los flujos).
- `monthly_forecast`: recalcula pronóstico/backtest y registra la corrida en **MLflow** (métricas y `MODEL_VERSION` por tag de imagen + fecha). Sin MLflow configurado, el registro es no-op con aviso en log.
- Sin Prefect instalado localmente, ambos flujos corren como funciones planas: `python -m flows.flows daily_validation|monthly_forecast`.

## Verificación

```powershell
pytest                      # fórmulas doradas, contrato API, flujo reserva→alerta→notificación, RBAC
python scripts/verify_parity.py   # KPIs/PP/SM contra los valores verificados del backend Node
```

Valores dorados: inventario **4714.72 M COP**, OTIF **30.65 %**, MAT-001 (RCA 10, PP 2, SM 10), MAT-060 (PP 11, SM 203), backtest 90 materiales / mejora −8.2 %.

## Limitaciones declaradas

- En la máquina de desarrollo no hay Docker: el Compose/Dockerfile se validan por sintaxis y la suite corre sobre SQLite temporal; el build real de imágenes se hace en el servidor on-premise.
- `statsforecast`/`LightGBM`/`hierarchicalforecast` se usan como **experimentos** registrados en MLflow; el motor servido por defecto es la implementación determinista con numpy (paridad con el Node). Migrar el pronóstico servido a statsforecast exige revalidar paridad.
- Cifrado en reposo/TDE y retención de datos dependen de la infraestructura del cliente; la app aporta minimización, hashing y configuración, no sustituye controles perimetrales.
- La probabilidad de quiebre se calcula al cargar el Excel (se congela hasta la próxima carga), igual que en el backend Node.
