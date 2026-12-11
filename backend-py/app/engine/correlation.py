import itertools

import numpy as np

CORR_VARIABLES = [
    {"key": "utilidad_operativa", "label": "Utilidad Operativa (U_i)"},
    {"key": "demora_catalogo_dias", "label": "Demora Catálogo (días)"},
    {"key": "retraso_proveedor_dias", "label": "Retraso Proveedor Real (días)"},
    {"key": "demora_efectiva_dias", "label": "Demora Efectiva (días)"},
    {"key": "costo_unitario_cop", "label": "Precio Unitario (COP)"},
    {"key": "stock_fisico", "label": "Stock Físico"},
    {"key": "posicion_inventario", "label": "Posición Inventario"},
    {"key": "unidades_compradas_60m", "label": "Unidades Compradas 60m"},
    {"key": "consumo_60m", "label": "Consumo 60m"},
    {"key": "faltantes_60m", "label": "Faltantes 60m"},
    {"key": "cantidad_instalada", "label": "Cantidad Instalada"},
    {"key": "score_criticidad", "label": "Score Criticidad"},
]


def _interpret(a_key, b_key, a_label, b_label, r):
    direction = "directa" if r > 0 else "inversa"
    mag = "fuerte" if abs(r) >= 0.7 else "moderada" if abs(r) >= 0.4 else "débil" if abs(r) >= 0.2 else "muy débil"
    key = "|".join(sorted([a_key, b_key]))
    if key == "demora_efectiva_dias|score_criticidad":
        return f"Correlación {mag} {direction}: a mayor demora efectiva, {'tiende a subir' if r>0 else 'tiende a bajar'} el score de criticidad (impacta ventana de riesgo)."
    if key == "demora_catalogo_dias|retraso_proveedor_dias":
        return f"Correlación {mag} {direction}: el lead time de catálogo {'se asocia' if r>0 else 'no se asocia'} con retrasos reales del proveedor."
    if key == "faltantes_60m|score_criticidad":
        return f"Correlación {mag} {direction}: los materiales con más faltantes {'concentran' if r>0 else 'no concentran'} mayor criticidad."
    if key == "costo_unitario_cop|score_criticidad":
        return f"Correlación {mag} {direction}: el precio unitario {'empuja' if r>0 else 'no empuja'} la criticidad vía impacto financiero (P_i)."
    if key == "consumo_60m|unidades_compradas_60m":
        return f"Correlación {mag} {direction}: coherencia entre demanda histórica y compras ejecutadas."
    return f"Correlación {mag} {direction} entre {a_label} y {b_label} (r={r})."


def correlation_matrix(materials):
    keys = [v["key"] for v in CORR_VARIABLES]
    if materials:
        data = np.array([[float(m.get(k) or 0) for k in keys] for m in materials], dtype=float)
        with np.errstate(invalid="ignore", divide="ignore"):
            corr = np.corrcoef(data, rowvar=False)
        corr = np.nan_to_num(corr, nan=0.0)
        matrix = [[round(float(corr[i][j]), 4) for j in range(len(keys))] for i in range(len(keys))]
    else:
        matrix = [[0.0] * len(keys) for _ in keys]
    pairs = []
    for i, j in itertools.combinations(range(len(keys)), 2):
        r = matrix[i][j]
        pairs.append({"a": keys[i], "aLabel": CORR_VARIABLES[i]["label"], "b": keys[j], "bLabel": CORR_VARIABLES[j]["label"],
                      "r": r, "abs": abs(r), "interpretacion": _interpret(keys[i], keys[j], CORR_VARIABLES[i]["label"], CORR_VARIABLES[j]["label"], r)})
    pairs.sort(key=lambda p: -p["abs"])
    return {"variables": CORR_VARIABLES, "matrix": matrix, "top": pairs[:12], "pairsCount": len(pairs)}
