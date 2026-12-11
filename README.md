# Repuestos a Tiempo IA — Prototipo de optimización de inventarios de bodegas

Prototipo funcional para el reto de optimización de inventarios de materiales y repuestos críticos (Ecopetrol S.A., Hackathon Startup Week Cartagena). Clasifica y prioriza materiales, analiza la demanda, evalúa parámetros de reposición (PP/SM) y recomienda **qué acción tomar, cuánto y cuándo**, explicando cada recomendación con los datos y reglas que la sustentan.

> **Condición de uso:** la base de datos es **sintética** (100 materiales ficticios, corte 30/11/2026). El prototipo **no es apto para decisiones operativas reales**. No se inventan costos de almacenamiento, pérdidas por producción ni penalizaciones de seguridad: ninguno de esos valores está en los archivos de entrada.

Instructivo aplicado: *Guía del Reto — Optimización de inventarios de materiales y repuestos críticos* (diciembre 2026), con las fórmulas y supuestos de su sección 6–8 y de la hoja `Guia` del Excel.

## Ejecución local

Requisito: **Node.js ≥ 22.5** (recomendado Node 24+ por `node:sqlite` nativo; en Node 22 se usa `--experimental-sqlite` vía scripts).

```powershell
# 1) Instalar dependencias (raíz: workspaces backend + frontend)
npm install

# 2) Colocar el Excel del reto en ./data (nombre Hackathon_Datos_Reto_de_Bodegas.xlsx o *_2.xlsx)
#    La aplicación también lo busca automáticamente al arrancar.

# 3) Modo desarrollo (backend :4000 + frontend :5173 en proxy /api)
npm run dev
# Frontend: http://localhost:5173   ·   API: http://localhost:4000/api/health

# 4) Alternativa: un solo servicio (API + frontend compilado)
npm run build
npm start
```

Sin dependencias de pago: ingesta con `xlsx` (SheetJS) + mapeo difuso propio, SQLite con `node:sqlite`, frontend React + Vite + Tailwind + Recharts + Lucide.

## Estructura

```
./                      package.json (workspaces) · README.md · .gitignore
./data/                 Excel del reto y runtime.db (gitignored)
./backend/
  server.js             Express: /api + sirve frontend/dist en producción
  db/sqlite.js          SQLite (WAL): OCs, reservas, recepciones, conteos, solicitudes, audit log
  ingest/
    loader.js           Carga del workbook, casts, validaciones de calidad (claves únicas, duplicados, meses)
    schema.js           Mapeo semántico de hojas/columnas por sinónimos ERP (distancia de edición)
  engine/
    store.js            Estado en memoria + inventario en vivo + KPIs + dashboard + recomendaciones
    formulas.js         RCA / PP / SM / posición / cobertura (año de 360 días) + clasificación ADI/CV²
    forecast.js         SBA y TSB (obsolescencia p<0.08) + bootstrap de Willemain (1500 iteraciones)
    backtest.js         Validación temporal dic-2021..nov-2025 (train) vs dic-2025..nov-2026 (test)
    criticality.js      Score U/D/P/S 0–100, niveles 1–4, rankings (pesos configurables)
    correlation.js      Pearson r para 12 variables, con interpretación operativa
    optimizer.js        Mochila 0–1 exacta (DP) bajo presupuesto en M COP
  routes/
    ingest.js           load-default / upload / reset demo / purchase-orders (+receive)
    analytics.js        status, kpis, materials(+detalle), correlation, recommendations, optimizer, backtest, plans, dashboard
    ops.js              reservations, cycle-counts, criticality-requests, audit
./frontend/             Vite + React: src/App.jsx (shell, 3 roles, vistas, modales), src/api.js, src/utils/format.js
```

La carga/validación, la clasificación, el pronóstico, las reglas de inventario y la interfaz están separados en módulos independientes.

## Datos de entrada y validaciones

Excel de 7 hojas relacionadas por `id_material` (y `id_plan` entre Compras y Planes): `Guia` (19 reglas), `Catalogo` (100 materiales), `Parametros` (100), `Historico_mensual` (5.400 = 90 materiales × 60 meses), `Compras` (411), `Planes` (143), `Diccionario` (70 definiciones).

Validaciones aplicadas al cargar (reportadas en `quality` de `/api/status` y visibles vía API):

- Clave `mes + id_material` única en `Historico_mensual`; duplicados reportados.
- IDs de material sin duplicar en `Catalogo`; cobertura de meses (dic-2021 a nov-2026) y materiales con historia (90; los 10 nuevos no tienen historia).
- Compras con `id_plan` sin plan correspondiente (huérfanas) reportadas; compras se agregan por material/plan antes de cruzar, para no duplicar cantidades.
- Identidades contables verificadas sobre los datos: `demanda = consumo + faltante` y `stock_final = stock_inicial + entradas − consumo` en las 5.400 filas.
- Los blancos se tratan como *no aplica / no observado* (p. ej. `consumo_3_anios = 0` en códigos nuevos significa "sin historia", nunca demanda cero).
- **No se suman cantidades de unidades distintas** (UND/KIT): las agregaciones globales son en COP nominales (stock × costo unitario). Fechas como texto ISO ordenable; costos en COP nominales.

## Reglas de negocio implementadas

### Clases oficiales (no se reasignan)
La clase se toma **siempre de `Catalogo`**; nunca se recalcula desde el historial:

| Clase | Significado | Política |
|---|---|---|
| A | Disponibilidad operativa | Mantener inventario; PP/SM |
| B | Seguridad de procesos | Mantener inventario; PP/SM |
| C | Alta rotación | Reposición recurrente; PP/SM |
| D | Mantenimiento programado / solicitud específica | Por plan, sin PP/SM permanente |
| E | Parada de planta | Por plan y fecha, sin PP/SM permanente |

- Desempates de prioridad: **B > A > C**. Para D/E se prioriza por plan y fecha.
- Un A/B con demanda cero en 60 meses **no se elimina ni se degrada**: se marca con la bandera `requiere_validacion_tecnica` y el motivo indica que requiere validación técnica humana (11 casos en los datos: 5 existentes y 6 nuevos A/B).
- Las etiquetas analíticas (bajo PP, riesgo de quiebre, plazo largo, etc.) son **separadas** de la clase oficial y nunca la cambian.

### Parámetros de reposición (solo A, B y C)
Con año comercial de **360 días** y redondeos del instructivo:

- **RCA** (rata de consumo anual): código nuevo A/B/C → `cantidad_instalada × 10 %`; existente A/B → `máx(consumo 3 años ÷ 3, cantidad_instalada × 20 %)`; existente C → `consumo 3 años ÷ 3` si es positivo, si no `cantidad_instalada × 20 %`.
- **PP teórico** = `tiempo_entrega_días × RCA ÷ 360`; **PP operativo** = máx(1, techo(PP teórico)).
- **SM 1 año** = techo(RCA); **SM 2 años** = techo(2 × RCA); **SM vigente** = máx(PP, techo(RCA × horizonte)). El horizonte por defecto es el de la hoja `Parametros` por material (78 materiales a 1 año, 22 a 2 años); el simulador ADIN permite forzar 1 o 2 años para comparar.
- **Posición de inventario** = stock físico + órdenes de compra abiertas (el tránsito cuenta para la posición, pero **no** es inventario físico disponible ni se suma a él).
- **Sugerencia**: si `posición ≤ PP` → `máx(0, SM vigente − posición)`; en caso contrario, 0. Las compras en tránsito no son stock disponible para atender demanda inmediata.

La plataforma distingue además el inventario **operativo en vivo**: `stock_libre = stock_físico − reservado_OT` y `posición_neta = stock_físico + pendientes − reservado_OT`, usados por los flujos de bodega/mantenimiento sobre la misma base de datos.

### D y E (por planes, sin compra automática)
Sin PP/SM. La recomendación es **contextual**: muestra el próximo plan pendiente (código y fecha), cantidad planificada total, disponible neto, déficit `máx(0, pendiente − stock_libre)`, y las compras ya asociadas al plan vía `id_plan` (9 de los 27 planes pendientes ya tienen compra asociada). La acción es *revisar plan / comprar según plan*, nunca una compra automática por stock mínimo.

### Conceptos separados
- **Demanda** (solicitada, incluye lo no atendido) = objetivo del pronóstico.
- **Consumo** (efectivamente entregado) y **faltante** (demanda − consumo): los faltantes no se arrastran al mes siguiente.
- **Stock físico** vs. **en tránsito/entregas abiertas**: cantidades distintas.

## Método analítico

### Criticidad (puntaje configurable, no cambia la clase)
`Score = w_U·U + w_D·D + w_P·P + w_S·S` en escala 0–100, pesos por defecto 0.35/0.25/0.20/0.20, ajustables en el simulador ADIN (se normalizan en el servidor; suma ≠ 1 se renormaliza). Niveles: 1 Crítico extremo ≥60, 2 Alto ≥48, 3 Medio ≥36, 4 Bajo <36.

- **U (utilidad operativa)**: base por clase (B>A>E>D>C, con refuerzo de flags `critico_proceso`/`critico_operativo`) + frecuencia de demanda 60m + cantidad instalada.
- **D (demora efectiva)**: lead time de catálogo + retraso promedio real del proveedor (desde `Compras`: recepción − prometida).
- **P (precio)**: costo unitario normalizado en escala logarítmica.
- **S (riesgo de stock)**: faltantes 60m + déficit de cobertura + probabilidad de quiebre.

La prioridad de la cola A/B/C se ordena por score con desempate **B > A > C**; los D/E se ordenan por fecha del próximo plan. Explicación por material: clase, posición frente a PP, demanda prevista en el plazo, faltantes recientes y lead time.

### Pronóstico y validación temporal (sin fuga)
- Objetivo: **demanda mensual** (nunca solo consumo).
- Clasificación de la serie con ADI (umbral 1.32) y CV² (0.49): suave, intermitente, errática o errática-intermitente.
- Métodos: referencia simple = **promedio de los últimos 12 meses** del periodo de desarrollo; método analítico = **SBA** (Croston-SBA, α=0.15) o **TSB** (probabilidad de demanda; obsolescencia si p < 0.08), elegido según el tipo de serie usando **solo datos de train**.
- Validación: desarrollo **dic-2021 a nov-2025** (48 meses) y prueba **dic-2025 a nov-2026** (12 meses). Ningún pronóstico de prueba usa datos posteriores a su fecha simulada, ni parámetros recalculados al corte, ni recepciones futuras.
- Métricas por material y agregadas: **MAE** y **WAPE** = Σ|error| / Σdemanda real × 100. Si la demanda total de prueba es cero, el WAPE es **n/a** (no aplica), no cero.
- **Resultado honesto (verificable en la app, rol Planificador → “Validación de pronóstico”)**: sobre 90 materiales, MAE referencia 1.12 vs IA 1.21; WAPE 58.6 % vs 63.4 %; mejora −8.2 % (32 mejores, 40 peores, 18 sin cambio). Es decir, **con estos datos no se puede afirmar que SBA/TSB supere a la referencia**: su MAE de prueba es mayor. Por eso el promedio de 12 meses se conserva como línea base y el método IA se presenta como apoyo explicable, no como mejora demostrada. Los 10 códigos nuevos no tienen historia y quedan fuera del backtest.
- **Bootstrap de Willemain** (1500 iteraciones, Markov de dos estados cero/no-cero + jitter) sobre la demanda durante el lead time efectivo → `ROP_IA` (percentil 90) y probabilidad de quiebre. Es un estimador de riesgo, no una observación.
- **Correlación de Pearson** entre 12 variables (utilidad, demoras, precio, stock, posición, compras, consumo, faltantes, instalados, score) con lectura operativa de los pares principales. Correlación no implica causalidad.

### Presupuestos y sensibilidad
El simulador ADIN permite cambiar pesos de criticidad, horizonte (1/2 años o el de Parámetros) y presupuesto máximo (M COP). Sin costos de almacenamiento ni penalizaciones inventados: el optimizador de mochila 0–1 maximiza Σ(score × P(quiebre)) sujeto al presupuesto, solo como criterio de priorización declarado. Cualquier comparación de estrategias usa las mismas demandas y supuestos de entrega; los resultados simulados **no** se presentan como ahorros reales.

## Interfaz (3 roles sobre la misma base en vivo)

> Nota de alcance: el selector de rol en la barra lateral cambia la vista de trabajo; **no hay autenticación ni permisos en el servidor** (cualquier cliente puede llamar la API). Es un prototipo demo de un solo usuario, no un sistema RBAC real.

1. **Administrador de Bodega** (naranja): KPIs físicos (existencias, disponibilidad A/B/C, entradas/salidas del último mes), estado del inventario contra PP/SM, movimientos recientes, pedidos pendientes de recepción (**Recibir** → el stock sube y la OC se cierra), registro de entradas/salidas, ajuste por conteo cíclico con motivo obligatorio, ubicaciones, consulta rápida de inventario y alertas bajo PP.
2. **Responsable de Mantenimiento** (índigo): planes pendientes y en riesgo (con déficit), repuestos necesarios próximos, solicitudes de materiales ligadas a OT (crear reserva → estado Pendiente), y reporte CSV de riesgo por déficit.
3. **Planificador ADIN** (verde `#00855A`): valor de inventario, nivel de servicio, órdenes sugeridas y capital inmovilizado; **cola de prioridad multivariable** (A/B/C por score con desempate B>A>C; D/E por fecha de plan) con filtros por clase, nivel, familia y búsqueda; **Aprobar OC** solo para A/B/C (los D/E muestran “Revisar plan”); simulador de pesos/horizonte/presupuesto; gráfico de criticidad; hallazgos de correlación; **sección de validación de pronóstico** con MAE/WAPE frente a la referencia; ficha de detalle por material (demanda/consumo/faltante 60m, stock, tránsito, pronóstico, PP/SM, últimos 12 meses, backtest) accesible desde inventario y desde la cola; exportación de recomendaciones a CSV con motivo, datos usados y riesgo.

Los flujos entre roles comparten estado: la OC aprobada por el Planificador aparece como pendiente recepción para Bodega; la solicitud de Mantenimiento crea una reserva que Bodega despacha y Mantenimiento cierra reportando el consumo real (el sobrante vuelve al stock libre). Todo queda en el audit log.

## Limitaciones y supuestos conocidos

- **Base sintética**: sin validez operativa real; magnitudes y relaciones son de ejemplo.
- **Sin fuga solo en el backtest**: el pronóstico al corte sí usa toda la historia (dic-2021 a nov-2026), que es lo correcto para recomendar hacia el futuro.
- **El método IA no supera a la referencia** en MAE/WAPE de prueba (−8.2 %): no se afirma mejora de servicio ni ahorros.
- La probabilidad de quiebre se calcula al cargar el Excel y no se refresca con movimientos operativos en vivo durante la sesión.
- El PP usa el lead time de catálogo (no la demora efectiva con retraso del proveedor); el retraso sí entra en criticidad (D) y en el bootstrap.
- “Utilidad operativa” (U) es un subíndice determinístico construido desde clase, flags críticos, frecuencia de demanda e instalados; no es una variable observada en el Excel.
- Los roles no tienen seguridad real (sin login ni autorización en API); controles decorativos de la demo: botón Configuración, campana y chip de usuario sin acción; modales de Ubicaciones (solo lectura/demo) y Registrar mantenimiento (sin persistencia).
- No hay recepción parcial modelada en la simulación del ejercicio (faltantes no se arrastran); la app sí permite recepción parcial operativa sobre las OC.

## Reproducibilidad

- Determinismo: el bootstrap usa una semilla derivable de los datos (sin aleatoriedad externa); re-ejecutar produce las mismas cifras salvo que cambie el Excel.
- `POST /api/demo/reset` borra el overlay runtime (OCs, reservas, recepciones, conteos, solicitudes y audit log) y recarga el Excel por defecto desde `./data`.
- Privacidad: `.gitignore` excluye `*.xlsx`, `*.db`, `*.sqlite*`, `/data/*` (excepto `.gitkeep`), `.env`, `node_modules` y `dist`. No subir el Excel ni la base de datos.
