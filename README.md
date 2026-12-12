# GasolCitys · lista de precios de respaldo

Copia automática, cada hora, de los **precios oficiales de las gasolineras de España** publicados por el
Ministerio para la Transición Ecológica y el Reto Demográfico. La usa la app GasolCitys solo cuando el servicio
oficial de precios no responde, para seguir mostrando los últimos datos oficiales.

- Lista: https://gasolcitys.github.io/precios/ (un fichero por provincia: `espejo-05.json` es Ávila, `espejo-28.json` Madrid…)
- Histórico para la previsión: `espejoh-CC.json`. Estado de la última copia: `espejo-estado.json`.
- Fuentes: servicio REST de precios de carburantes del Ministerio y, si no responde, el listado horario del
  Geoportal de gasolineras (geoportalgasolineras.es). Si las dos fallan, se mantiene la última copia buena.
- Se actualiza sola con GitHub Actions (`.github/workflows/lista.yml`, programa `espejo.mjs`).
  Cada ejecución deja lanzada la siguiente tras una pausa de 29 minutos (entorno «espera»); el horario de GitHub es solo respaldo.

Origen de los datos: Ministerio para la Transición Ecológica y el Reto Demográfico. Datos reutilizables según la
Ley 37/2007 sobre reutilización de la información del sector público, citando la fuente y la fecha de los datos.

© 2026 Beatriz Gil Moreno y Carlos Nieto Navas (programas). Los datos son del Ministerio.


## Otros países (desde la versión 2.3 de la app)

`paises.mjs` descarga los precios publicados por fuentes oficiales o abiertas de otros países y los guarda por casillas de 1° × 1°:
`pais-XX.json` (índice, medias y casillas) y `pais-XX-LAT_LON.json` (gasolineras de cada casilla). Estado: `pais-estado.json`.

| País | Fuente |
|---|---|
| Francia | Ministère de l’Économie, prix-carburants.gouv.fr (Licence Ouverte 2.0) |
| Portugal | DGEG — Direção-Geral de Energia e Geologia |
| Italia | MIMIT — Osservaprezzi carburanti (IODL 2.0) |
| Austria | E-Control, Spritpreisrechner (solo publica las más baratas de cada zona) |
| Reino Unido | Esquema abierto de precios de las cadenas (CMA) |
| Eslovenia | goriva.si |
| Croacia | Ministarstvo gospodarstva, mzoe-gor.hr |
| Islandia | gasvaktin.is |
| México | Comisión Reguladora de Energía (CRE) |
| Australia Occidental | FuelWatch, Government of Western Australia |
| Moldavia | ANRE, e-Carburanți |
| Quebec (Canadá) | Régie de l’énergie du Québec, regieessencequebec.ca |
| Alemania | Tankerkönig / MTS-K (CC BY 4.0), solo si hay clave `TANKERKOENIG_KEY` |

Rumanía no está: no publica datos abiertos de precios por gasolinera.

Además:
- `pais-XX-h-LAT_LON.json`: historial diario de cada casilla (120 días), para la evolución y la previsión de cada país.
- `extra-XX.json` (`extras-paises.mjs`): región de cada gasolinera (límites de geoBoundaries, licencias abiertas; en Quebec,
  la región de la propia fuente) y sus servicios (fuente oficial del país cuando los publica —Francia, Portugal, Croacia,
  Australia Occidental— y © colaboradores de OpenStreetMap, ODbL). Se revisa cada país una vez al mes.
