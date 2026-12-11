# syntax=docker/dockerfile:1
FROM python:3.12-slim AS base
ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
WORKDIR /srv/backend-py
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl libgomp1 \
 && rm -rf /var/lib/apt/lists/*

FROM base AS deps
COPY pyproject.toml ./
RUN pip install --no-cache-dir \
      fastapi "uvicorn[standard]" sqlalchemy alembic "psycopg[binary]" pydantic pydantic-settings \
      openpyxl python-multipart pyjwt numpy pandas scikit-learn statsforecast statsmodels \
      lightgbm hierarchicalforecast pulp prometheus-client structlog httpx

FROM deps AS runtime
COPY app ./app
COPY flows ./flows
RUN useradd --create-home --uid 10001 appuser \
 && mkdir -p /srv/backend-py/uploads /srv/backend-py/data \
 && chown -R appuser:appuser /srv/backend-py
USER appuser
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD curl -fs http://localhost:8000/api/health || exit 1
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
