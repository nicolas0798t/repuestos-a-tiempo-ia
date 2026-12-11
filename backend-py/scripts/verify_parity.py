"""Compara la salida del motor Python contra los valores verificados del backend Node.

Uso (desde backend-py/):
    python scripts/verify_parity.py
Env: DATABASE_URL, DATA_DIR (por defecto ../data, sqlite temporal).
"""
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
_tmp = tempfile.mkdtemp(prefix="parity-")
os.environ.setdefault("DATABASE_URL", f"sqlite:///{Path(_tmp) / 'parity.db'}")
os.environ.setdefault("DATA_DIR", str(Path(__file__).resolve().parents[2] / "data"))

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402

EXPECTED = {
    "total_materiales": 100,
    "valor_inventario_mcop": 4714.72,
    "otif_pct": 30.65,
}

with TestClient(app) as client:
    kpis = client.get("/api/kpis").json()["kpis"]
    print("KPIs Python:", {k: kpis.get(k) for k in EXPECTED})
    ok = True
    for k, v in EXPECTED.items():
        match = kpis.get(k) == v
        ok &= match
        print(f"{'OK ' if match else 'DIFF'} {k}: esperado={v} obtenido={kpis.get(k)}")
    bt = client.get("/api/backtest").json()["aggregate"]
    print("Backtest:", bt)
    m60 = client.get("/api/materials/MAT-060").json()["material"]
    print(f"MAT-060 PP={m60['pp_operativo']} SM={m60['sm_vigente']} (esperado 11/203)")
    ok &= m60["pp_operativo"] == 11 and m60["sm_vigente"] == 203
    print("PARIDAD:", "OK" if ok else "REVISAR")
    sys.exit(0 if ok else 1)
