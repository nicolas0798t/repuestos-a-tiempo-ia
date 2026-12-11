"""Pronóstico intermitente (SBA/TSB) + bootstrap de Willemain.

Implementación determinista con numpy. Si `statsforecast` está instalado y
`USE_STATSFORECAST=1`, el flujo mensual puede comparar contra AutoETS como
experimento (ver flows/); el motor por defecto conserva paridad con el
backend Node.
"""
import os

import numpy as np

from app.engine.formulas import classify_series


def _demands(history_rows):
    return np.array([float(r.get("demanda") or 0) for r in history_rows], dtype=float)


def forecast_sba(history_rows):
    d = _demands(history_rows)
    nz = np.flatnonzero(d > 0)
    if len(nz) == 0:
        return {"method": "SBA", "forecastPerMonth": 0.0, "alpha": 0.15}
    sizes = d[nz]
    intervals = np.diff(nz).astype(float)
    z_hat = float(sizes[0])
    p_hat = float(intervals[0]) if len(intervals) else float(len(d) / max(1, len(nz)))
    last = int(nz[0])
    for i in nz[1:]:
        z_hat = 0.15 * float(d[i]) + 0.85 * z_hat
        p_hat = 0.15 * float(i - last) + 0.85 * p_hat
        last = int(i)
    sba = 0.925 * (z_hat / max(p_hat, 1e-4))
    return {"method": "SBA", "forecastPerMonth": max(0.0, round(float(sba), 6)), "zHat": round(z_hat, 6), "pHat": round(p_hat, 6), "alpha": 0.15}


def forecast_tsb(history_rows):
    d = _demands(history_rows)
    if len(d) == 0:
        return {"method": "TSB", "forecastPerMonth": 0.0, "probDemand": 0.0, "obsolescencia": False}
    alpha, beta = 0.15, 0.05
    prob, size, seen = 0.1, 0.0, False
    for v in d:
        if v > 0:
            prob += alpha * (1 - prob)
            size = size + beta * (v - size) if seen else float(v)
            seen = True
        else:
            prob += alpha * (0 - prob)
    if not seen:
        prob, size = 0.0, 0.0
    return {
        "method": "TSB",
        "forecastPerMonth": max(0.0, round(float(prob * size), 6)),
        "probDemand": round(float(prob), 6),
        "size": round(float(size), 6),
        "alpha": alpha, "beta": beta,
        "obsolescencia": bool(prob < 0.08 and seen),
    }


def select_forecast(history_rows, series=None):
    series = series or classify_series(history_rows)
    sba, tsb = forecast_sba(history_rows), forecast_tsb(history_rows)
    tipo = series.get("tipo") or "intermitente"
    if tsb["obsolescencia"]:
        chosen, reason = tsb, "TSB seleccionado: probabilidad de demanda cayó bajo 0.08 (obsolescencia)."
    elif tipo in ("erratica_intermitente", "lumpy"):
        chosen, reason = tsb, "TSB seleccionado por serie errática/intermitente."
    elif tipo == "intermitente":
        chosen, reason = sba, "SBA seleccionado: serie intermitente sin señal fuerte de obsolescencia."
    elif tipo == "erratica":
        chosen, reason = tsb, "TSB seleccionado por variabilidad errática."
    else:
        d = _demands(history_rows)
        avg = float(d.mean()) if len(d) else 0.0
        chosen = {"method": "PROMEDIO_SUAVE", "forecastPerMonth": round(avg, 6), "avg": round(avg, 6)}
        reason = "Serie suave: promedio mensual (SBA/TSB como referencia)."
    return {"chosen": chosen, "sba": sba, "tsb": tsb, "reason": reason}


def bootstrap_lead_time_demand(history_rows, lead_time_days, iterations=1500):
    d = np.maximum(0, _demands(history_rows))
    n = len(d)
    lt_months = max(1, int(np.ceil((float(lead_time_days or 30)) / 30)))
    if n == 0:
        return {"samples": [], "ltMonths": lt_months, "iterations": iterations, "mean": 0.0, "p50": 0, "p80": 0, "p90": 0, "p95": 0, "ropIA": 0}
    states = (d > 0).astype(int)
    t00 = t01 = t10 = t11 = 0
    for a, b in zip(states[:-1], states[1:]):
        if a == 0 and b == 0: t00 += 1
        elif a == 0: t01 += 1
        elif b == 0: t10 += 1
        else: t11 += 1
    nz_frac = float(states.mean()) if n else 0.0
    p01 = float(t01 / (t00 + t01)) if (t00 + t01) else nz_frac
    p11 = float(t11 / (t10 + t11)) if (t10 + t11) else nz_frac
    nonzero = d[d > 0]
    seed = int((int(d.sum()) * 97 + int(lead_time_days or 0) * 31 + 123456789) % (2**32))
    rng = np.random.default_rng(seed)
    samples = np.zeros(iterations, dtype=float)
    start_state = int(states[-1]) if n else 0
    for it in range(iterations):
        st = start_state
        total = 0.0
        for _ in range(lt_months):
            r = rng.random()
            st = (1 if r < p01 else 0) if st == 0 else (1 if r < p11 else 0)
            if st == 1 and len(nonzero):
                base = float(nonzero[int(rng.integers(0, len(nonzero)))])
                jitter = 1 + int(rng.integers(0, 2))
                val = round(base * jitter + (rng.random() - 0.5) * 0.2 * base)
                total += max(1, val)
        samples[it] = total
    samples.sort()
    def pct(q):
        return float(samples[min(len(samples) - 1, int(len(samples) * q))])
    return {
        "ltMonths": lt_months, "iterations": iterations,
        "mean": round(float(samples.mean()), 4), "std": round(float(samples.std()), 4),
        "p50": pct(0.50), "p70": pct(0.80), "p80": pct(0.80), "p90": pct(0.90), "p95": pct(0.95),
        "ropP70": pct(0.80), "ropIA": pct(0.90), "samples": samples,
    }


def prob_quiebre(samples, posicion_disponible) -> float:
    if samples is None or len(samples) == 0:
        return 0.0
    return round(float(np.mean(np.asarray(samples) > posicion_disponible)), 4)


def statsforecast_available() -> bool:
    if os.environ.get("USE_STATSFORECAST", "") != "1":
        return False
    try:
        import statsforecast  # noqa: F401
        return True
    except Exception:
        return False
