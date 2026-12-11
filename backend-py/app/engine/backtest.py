import numpy as np

from app.engine.forecast import forecast_sba, forecast_tsb

TRAIN_END = "2025-11-01"
TEST_START = "2025-12-01"
TEST_END = "2026-11-01"


def split_history(rows):
    srt = sorted(rows, key=lambda r: str(r.get("mes") or ""))
    train = [r for r in srt if str(r.get("mes") or "") <= TRAIN_END]
    test = [r for r in srt if TEST_START <= str(r.get("mes") or "") <= TEST_END]
    return train, test


def _mae(actual, pred):
    return float(np.mean(np.abs(np.array(actual) - np.array(pred)))) if len(actual) else None


def backtest_material(history_rows):
    train, test = split_history(history_rows)
    if len(train) < 12 or not test:
        return {"ok": False, "reason": "Datos insuficientes para backtest", "trainMonths": len(train), "testMonths": len(test)}
    actual = [float(r.get("demanda") or 0) for r in test]
    last12 = [float(r.get("demanda") or 0) for r in train[-12:]]
    ref_avg = sum(last12) / max(1, len(last12))
    ref_pred = [ref_avg] * len(actual)

    sba, tsb = forecast_sba(train), forecast_tsb(train)
    dtr = np.array([float(r.get("demanda") or 0) for r in train])
    nz_idx = np.flatnonzero(dtr > 0)
    intervals = np.diff(nz_idx).astype(float) if len(nz_idx) > 1 else np.array([])
    adi = float(intervals.mean()) if len(intervals) else 999.0
    nz = dtr[dtr > 0]
    mean_nz = float(nz.mean()) if len(nz) else 0.0
    cv2 = float((nz.std() / mean_nz) ** 2) if mean_nz > 0 and len(nz) > 1 else 0.0
    if tsb["obsolescencia"]:
        ia_val, ia_method = tsb["forecastPerMonth"], "TSB(obsolescencia)"
    elif adi <= 1.32 and cv2 <= 0.49:
        ia_val, ia_method = float(dtr.mean()) if len(dtr) else 0.0, "PROMEDIO_SUAVE"
    elif cv2 > 0.49:
        ia_val, ia_method = tsb["forecastPerMonth"], "TSB"
    else:
        ia_val, ia_method = sba["forecastPerMonth"], "SBA"
    ia_pred = [max(0.0, float(ia_val))] * len(actual)

    mae_ref, mae_ia = _mae(actual, ref_pred), _mae(actual, ia_pred)
    mejora = ((mae_ref - mae_ia) / mae_ref * 100) if (mae_ref and mae_ref > 0) else (0 if mae_ref == 0 and mae_ia == 0 else None)
    sum_actual = float(np.sum(actual))
    abs_err = lambda pred: float(np.sum(np.abs(np.array(actual) - np.array(pred))))
    return {
        "ok": True, "trainMonths": len(train), "testMonths": len(test), "actual": actual,
        "refAvg": round(ref_avg, 6), "iaForecastPerMonth": round(float(ia_val), 6), "iaMethod": ia_method,
        "mae_referencia": round(mae_ref, 6), "mae_ia": round(mae_ia, 6),
        "mejora_pct": None if mejora is None else round(mejora, 2),
        "wape_referencia": round(abs_err(ref_pred) / sum_actual * 100, 2) if sum_actual > 0 else None,
        "wape_ia": round(abs_err(ia_pred) / sum_actual * 100, 2) if sum_actual > 0 else None,
        "suma_actual_test": round(sum_actual, 6),
    }


def aggregate_backtest(per_material):
    ok = [r for r in per_material if (r.get("backtest") or {}).get("ok")]
    if not ok:
        return {"materials": 0, "mae_referencia": None, "mae_ia": None, "mejora_pct": None, "wape_referencia": None, "wape_ia": None}
    mae_ref = sum(r["backtest"]["mae_referencia"] for r in ok) / len(ok)
    mae_ia = sum(r["backtest"]["mae_ia"] for r in ok) / len(ok)
    sum_actual = sum(r["backtest"].get("suma_actual_test") or 0 for r in ok)
    err_ref = sum(r["backtest"]["mae_referencia"] * (r["backtest"].get("testMonths") or 0) for r in ok)
    err_ia = sum(r["backtest"]["mae_ia"] * (r["backtest"].get("testMonths") or 0) for r in ok)
    return {
        "materials": len(ok),
        "mae_referencia": round(mae_ref, 6), "mae_ia": round(mae_ia, 6),
        "mejora_pct": round(((mae_ref - mae_ia) / mae_ref) * 100, 2) if mae_ref > 0 else 0,
        "wape_referencia": round(err_ref / sum_actual * 100, 2) if sum_actual > 0 else None,
        "wape_ia": round(err_ia / sum_actual * 100, 2) if sum_actual > 0 else None,
        "mejores": sum(1 for r in ok if (r["backtest"].get("mejora_pct") or 0) > 0),
        "peores": sum(1 for r in ok if (r["backtest"].get("mejora_pct") or 0) < 0),
    }
