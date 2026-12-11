import os
from pathlib import Path

import pytest

# El Excel del reto no viaja en el repo: sin archivo en DATA_DIR se omiten los tests de API.
_data_dir = Path(os.environ.get("DATA_DIR", "../data"))
if not any(_data_dir.glob("*.xlsx")) and not any(_data_dir.glob("*.xls")):
    pytest.skip("Sin Excel del reto en DATA_DIR (excluido del repo por confidencialidad)", allow_module_level=True)


@pytest.fixture(autouse=True, scope="module")
def _reset(client):
    r = client.post("/api/demo/reset", json={})
    assert r.status_code == 200, r.text


def test_status_y_kpis(client):
    st = client.get("/api/status").json()
    assert st["loaded"] is True
    assert st["counts"]["Catalogo"] == 100
    assert st["counts"]["Historico_mensual"] == 5400
    k = client.get("/api/kpis").json()
    assert k["kpis"]["valor_inventario_mcop"] == 4714.72
    assert k["kpis"]["total_materiales"] == 100
    assert k["kpis"]["otif_pct"] == 30.65


def test_materiales_pp_sm(client):
    m1 = client.get("/api/materials/MAT-001").json()["material"]
    assert m1["pp_operativo"] == 2 and m1["sm_vigente"] == 10 and m1["rca"] == 10.0
    m60 = client.get("/api/materials/MAT-060").json()["material"]
    # Horizonte por defecto = el de Parametros por material (MAT-060: 2 años)
    assert m60["pp_operativo"] == 11 and m60["sm_vigente"] == 203
    det = client.get("/api/materials/MAT-060").json()
    assert len(det["historico"]) == 60


def test_backtest_endpoint(client):
    bt = client.get("/api/backtest").json()
    assert bt["aggregate"]["materials"] == 90
    assert bt["aggregate"]["wape_referencia"] is not None
    assert bt["aggregate"]["mejora_pct"] == -8.2


def test_flujo_reserva_alerta_notificacion(client):
    r = client.post("/api/reservations", json={"id_material": "MAT-001", "cantidad": 9, "ot": "OT-PY-1", "tipo_ot": "Correctivo", "solicitante": "mantenimiento"})
    assert r.status_code == 200, r.text
    gen = r.json().get("alertas_generadas", [])
    assert any(g["id_material"] == "MAT-001" and g["tipo"] == "BAJO_PP" for g in gen)
    nb = client.get("/api/notifications?rol=bodega&soloNoLeidas=true").json()
    assert any(n["tipo"] == "RESERVA_PENDIENTE" for n in nb["notifications"])
    rid = r.json()["id"]
    d = client.post(f"/api/reservations/{rid}/dispatch", json={"usuario": "bodega"})
    assert d.status_code == 200
    nm = client.get("/api/notifications?rol=mantenimiento&soloNoLeidas=true").json()
    assert any(n["tipo"] == "DESPACHO" for n in nm["notifications"])


def test_rbac_cuando_auth_activo(client, monkeypatch):
    from app.core import security
    from app.core.security import create_access_token

    monkeypatch.setattr(security.settings, "auth_enabled", True)
    bodega = create_access_token("ana", "bodega")
    plan = create_access_token("pedro", "planificador")
    # Sin token -> 401 en ruta protegida
    assert client.post("/api/purchase-orders", json={"id_material": "MAT-001", "cantidad": 1}).status_code == 401
    # Bodega no puede crear OC (rol planificador) -> 403
    r = client.post("/api/purchase-orders", json={"id_material": "MAT-001", "cantidad": 1}, headers={"Authorization": f"Bearer {bodega}"})
    assert r.status_code == 403
    # Planificador sí
    r = client.post("/api/purchase-orders", json={"id_material": "MAT-001", "cantidad": 1}, headers={"Authorization": f"Bearer {plan}"})
    assert r.status_code == 200, r.text
