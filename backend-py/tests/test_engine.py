from app.engine.backtest import aggregate_backtest, backtest_material
from app.engine.criticality import normalize_weights
from app.engine.formulas import calc_pp, calc_rca, calc_sm, classify_series


def test_rca_pp_sm_mat001():
    # MAT-001 (A, Existente): instalados 50, consumo 3a 0 -> RCA = max(0, 50*0.2) = 10
    rca = calc_rca("A", "Existente", 0, 50)
    assert rca == 10.0
    pp = calc_pp(rca, 41)["pp_operativo"]
    assert pp == 2
    assert calc_sm(rca, pp, 1) == 10


def test_rca_pp_sm_mat060():
    # MAT-060 (C, Existente): consumo 3a 304 -> RCA = 101.33; LT 37d -> PP 11; SM 2a = 203
    rca = calc_rca("C", "Existente", 304, 360)
    assert abs(rca - 304 / 3) < 1e-9
    pp = calc_pp(rca, 37)["pp_operativo"]
    assert pp == 11
    assert calc_sm(rca, pp, 2) == 203


def test_rca_nuevo():
    assert calc_rca("B", "Nuevo", 0, 40) == 4.0


def test_normalize_weights_suma_uno():
    w = normalize_weights({"w_utilidad": 2, "w_demora": 1, "w_precio": 1, "w_riesgo": 1})
    assert abs(sum(w.values()) - 1) < 1e-6


def test_classify_series_intermitente():
    rows = [{"demanda": 0}]*5 + [{"demanda": 3}] + [{"demanda": 0}]*5 + [{"demanda": 2}]
    s = classify_series(rows)
    assert s["tipo"] in ("intermitente", "erratica_intermitente")


def test_backtest_sin_fuga_wape():
    rows = []
    for i in range(60):
        y, m = 2021 + (11 + i) // 12, (11 + i) % 12 + 1
        rows.append({"mes": f"{y}-{m:02d}-01", "demanda": float(i % 3)})
    bt = backtest_material(rows)
    assert bt["ok"] is True
    assert bt["testMonths"] == 12
    agg = aggregate_backtest([{"backtest": bt}])
    assert agg["materials"] == 1
    assert agg["wape_referencia"] is not None
