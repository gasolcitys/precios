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
