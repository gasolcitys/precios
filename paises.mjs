// GasolCitys 2.3 — precios oficiales (o de fuentes públicas) de las gasolineras de otros países.
// Se ejecuta en el repositorio público gasolcitys/precios junto a espejo.mjs (GitHub Actions, cada 30 min) y deja en ESPEJO_DIR:
//   pais-XX.json            índice: moneda, fuentes, carburantes, medias del país y cuántas gasolineras hay en cada casilla
//   pais-XX-LAT_LON.json    gasolineras de una casilla de 1° × 1° (la app descarga solo las casillas de alrededor)
//   pais-estado.json        cuándo se actualizó cada país y si falló
//   pais-XX-h-LAT_LON.json  historial diario de la casilla (120 días; mismo formato que espejoh-CC de España: la app
//                           lo lee con D.histEspejo) para poder calcular la previsión de cada país
// Cada fila: [id, nombre, marca, lat, lon, dirección, localidad, fecha, { carburante: precio por litro en la moneda del país }]
// Carburantes con las claves de la app: g95, g95e10, g98, diesel, dp (diésel premium), glp, gnc, etanol (E85).
// Uso: node paises.mjs [FR,PT,...]   (sin argumento, todos los que toque según su intervalo)
import fs from 'node:fs';
import path from 'node:path';

const DIR = process.env.ESPEJO_DIR || 'pub';
fs.mkdirSync(DIR, { recursive: true });
const UA = { 'User-Agent': 'Mozilla/5.0 (GasolCitys; +https://gasolcitys.com)', Accept: '*/*' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(url, tipo = 'json', ms = 60000, intentos = 3) {
  let err;
  for (let i = 0; i < intentos; i++) {
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(ms) });
      if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url);
      return tipo === 'json' ? await r.json() : await r.text();
    } catch (e) { err = e; await sleep(1500 * (i + 1)); }
  }
  throw err;
}
// Varias descargas a la vez, sin pasar de «n» simultáneas
async function enParalelo(items, n, fn) { const out = []; let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; try { out[k] = await fn(items[k], k); } catch (e) { out[k] = null; } } })); return out; }
const num = v => { const x = parseFloat(String(v == null ? '' : v).replace(',', '.').replace(/[^\d.\-]/g, '')); return isFinite(x) ? x : null; };
const tc = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim().replace(/(^|[\s\-/(.'])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
const limpia = s => String(s || '').replace(/\s+/g, ' ').trim();
const hoyISO = () => new Date().toISOString().slice(0, 16).replace('T', ' ');

// ---------- Fuentes ----------
const PAISES = {
  FR: { nombre: 'Francia', moneda: 'EUR', cada: 30, fuente: 'Ministère de l’Économie (prix-carburants.gouv.fr), Licence Ouverte 2.0', async datos() {
    const L = await get('https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/prix-des-carburants-en-france-flux-instantane-v2/exports/json', 'json', 180000);
    const M = { Gazole: 'diesel', SP95: 'g95', E10: 'g95e10', SP98: 'g98', E85: 'etanol', GPLc: 'glp' };
    return L.map(s => {
      const p = {}; let f = '';
      try { JSON.parse(s.prix || '[]').forEach(x => { const k = M[x['@nom']], v = num(x['@valeur']); if (k && v) { p[k] = v; if ((x['@maj'] || '') > f) f = x['@maj']; } }); } catch (e) {}
      return [String(s.id), tc(s.ville) + ' · ' + tc(s.adresse), '', num(s.latitude) / 1e5, num(s.longitude) / 1e5, tc(s.adresse) + (s.cp ? ' · ' + s.cp : ''), tc(s.ville), f.slice(0, 16), p];
    });
  } },
  PT: { nombre: 'Portugal', moneda: 'EUR', cada: 60, fuente: 'DGEG — Direção-Geral de Energia e Geologia (precoscombustiveis.dgeg.gov.pt)', async datos() {
    const T = await get('https://precoscombustiveis.dgeg.gov.pt/api/PrecoComb/GetTiposCombustiveis');
    const clave = d => { d = d.toLowerCase(); if (/gpl/.test(d)) return 'glp'; if (/gnc|gás natural comprimido/.test(d)) return 'gnc'; if (/gasóleo simples/.test(d)) return 'diesel'; if (/gasóleo especial/.test(d)) return 'dp'; if (/gasolina simples 95/.test(d)) return 'g95'; if (/gasolina 98|gasolina especial 98/.test(d)) return 'g98'; return ''; };
    const tipos = (T.resultado || []).filter(t => t.fl_rodoviario && t.fl_ativo).map(t => [t.Id, clave(t.Descritivo)]).filter(t => t[1]);
    const S = {};
    for (const [id, k] of tipos) {
      for (let pag = 1; pag < 20; pag++) {
        const j = await get(`https://precoscombustiveis.dgeg.gov.pt/api/PrecoComb/PesquisarPostos?idsTiposComb=${id}&idMarca=&idTipoPosto=&idDistrito=&idsMunicipios=&qtdPorPagina=5000&pagina=${pag}`, 'json', 120000);
        const R = j.resultado || [];
        R.forEach(s => { const o = S[s.Id] || (S[s.Id] = [String(s.Id), limpia(s.Nome), limpia(s.Marca), s.Latitude, s.Longitude, limpia(s.Morada) + (s.CodPostal ? ' · ' + s.CodPostal : ''), tc(s.Localidade || s.Municipio), '', {}]); const v = num(s.Preco); if (v && (!o[8][k] || v < o[8][k])) o[8][k] = v; if ((s.DataAtualizacao || '') > o[7]) o[7] = s.DataAtualizacao; });
        if (R.length < 5000) break;
      }
    }
    return Object.values(S);
  } },
  IT: { nombre: 'Italia', moneda: 'EUR', cada: 360, fuente: 'MIMIT — Ministero delle Imprese e del Made in Italy (Osservaprezzi carburanti), IODL 2.0', async datos() {
    const [A, P] = await Promise.all([get('https://www.mimit.gov.it/images/exportCSV/anagrafica_impianti_attivi.csv', 'text', 240000), get('https://www.mimit.gov.it/images/exportCSV/prezzo_alle_8.csv', 'text', 240000)]);
    const S = {};
    A.split('\n').slice(2).forEach(l => { const c = l.split('|'); if (c.length < 10) return; const lat = num(c[8]), lon = num(c[9]); if (!lat || !lon) return; S[c[0]] = [c[0], limpia(c[4]) || tc(c[2]), limpia(c[2]), lat, lon, tc(c[5]), tc(c[6]) + (c[7] ? ' (' + c[7].trim() + ')' : ''), '', {}]; });
    const clave = d => { d = d.toLowerCase(); if (d === 'benzina') return 'g95'; if (d === 'gasolio') return 'diesel'; if (d === 'gpl') return 'glp'; if (d === 'metano') return 'gnc'; if (/blue super|hiq perform|benzina (plus|speciale)|100 ottani|v-power$/.test(d)) return 'g98'; if (/blue diesel|supreme diesel|hi-q diesel|gasolio (speciale|premium|plus)|v-power diesel|diesel e\+/.test(d)) return 'dp'; return ''; };
    // Precio de autoservicio si lo hay (el que paga la mayoría); si no, el atendido
    P.split('\n').slice(2).forEach(l => { const c = l.split('|'); const s = S[c[0]], k = clave(c[1] || ''), v = num(c[2]); if (!s || !k || !v || v < 0.5 || v > 4) return; const self = c[3] === '1', p = s[8]; if (!p[k] || (self && !p['_' + k]) || (self === !!p['_' + k] && v < p[k])) { p[k] = v; if (self) p['_' + k] = 1; } const f = (c[4] || '').trim(); const iso = f.replace(/^(\d\d)\/(\d\d)\/(\d{4}) (\d\d:\d\d).*/, '$3-$2-$1 $4'); if (iso > s[7]) s[7] = iso; });
    return Object.values(S).map(s => { Object.keys(s[8]).forEach(k => { if (k[0] === '_') delete s[8][k]; }); return s; });
  } },
  AT: { nombre: 'Austria', moneda: 'EUR', cada: 60, fuente: 'E-Control (Spritpreisrechner). Solo publica las gasolineras más baratas de cada zona', async datos() {
    const R = await get('https://api.e-control.at/sprit/1.0/regions?includeCities=false');
    const zonas = []; R.forEach(b => (b.subRegions || []).forEach(p => zonas.push(p.code)));
    const S = {}, M = { DIE: 'diesel', SUP: 'g95', GAS: 'gnc' };
    const tareas = []; zonas.forEach(z => ['DIE', 'SUP', 'GAS'].forEach(f => tareas.push([z, f])));
    await enParalelo(tareas, 6, async ([z, f]) => {
      const L = await get(`https://api.e-control.at/sprit/1.0/search/gas-stations/by-region?code=${z}&type=PB&fuelType=${f}&includeClosed=true`, 'json', 45000, 2);
      (L || []).forEach(s => { const o = S[s.id] || (S[s.id] = [String(s.id), limpia(s.name), '', s.location.latitude, s.location.longitude, limpia(s.location.address) + (s.location.postalCode ? ' · ' + s.location.postalCode : ''), tc(s.location.city), hoyISO(), {}]); (s.prices || []).forEach(x => { if (M[x.fuelType] && x.amount) o[8][M[x.fuelType]] = x.amount; }); });
    });
    return Object.values(S);
  } },
  GB: { nombre: 'Reino Unido', moneda: 'GBP', cada: 60, fuente: 'Esquema abierto de precios de carburantes de las cadenas del Reino Unido (CMA)', async datos() {
    const F = ['https://storelocator.asda.com/fuel_prices_data.json', 'https://fuelprices.esso.co.uk/latestdata.json', 'https://jetlocal.co.uk/fuel_prices_data.json', 'https://www.morrisons.com/fuel-prices/fuel.json', 'https://moto-way.com/fuel-price/fuel_prices.json', 'https://fuel.motorfuelgroup.com/fuel_prices_data.json', 'https://www.rontec-servicestations.co.uk/fuel-prices/data/fuel_prices_data.json', 'https://api.sainsburys.co.uk/v1/exports/latest/fuel_prices_data.json', 'https://www.sgnretail.uk/files/data/SGN_daily_fuel_prices.json', 'https://applegreenstores.com/fuel-prices/data.json', 'https://fuelprices.asconagroup.co.uk/newfuel.json', 'https://www.shell.co.uk/fuel-prices-data.html', 'https://www.bp.com/en_gb/united-kingdom/home/fuelprices/fuel_prices_data.json', 'https://www.tesco.com/fuel_prices/fuel_prices_data.json', 'https://www.karanretail.co.uk/fuel-prices/data.json'];
    const S = {}, M = { E10: 'g95', E5: 'g98', B7: 'diesel', SDV: 'dp' };
    const ok = await enParalelo(F, 5, async u => {
      const j = await get(u, 'json', 40000, 2);
      (j.stations || []).forEach(s => { const id = String(s.site_id), p = {}; Object.keys(s.prices || {}).forEach(k => { const v = num(s.prices[k]); if (M[k] && v) p[M[k]] = Math.round((v > 20 ? v / 100 : v) * 1000) / 1000; }); if (!Object.keys(p).length) return; S[id] = [id, limpia(s.brand) + ' · ' + tc(String(s.address || '').split(',')[0]), limpia(s.brand), num(s.location && s.location.latitude), num(s.location && s.location.longitude), tc(s.address) + (s.postcode ? ' · ' + s.postcode : ''), tc(String(s.address || '').split(',').pop()), String(j.last_updated || '').replace(/^(\d\d)\/(\d\d)\/(\d{4}) (\d\d:\d\d).*/, '$3-$2-$1 $4'), p]; });
      return u;
    });
    console.log('  GB cadenas que responden: ' + ok.filter(Boolean).map(u => new URL(u).hostname).join(', '));
    return Object.values(S);
  } },
  SI: { nombre: 'Eslovenia', moneda: 'EUR', cada: 60, fuente: 'goriva.si', async datos() {
    const S = [], M = { 95: 'g95', dizel: 'diesel', 98: 'g98', 100: 'g98', 'dizel-premium': 'dp', 'avtoplin-lpg': 'glp', cng: 'gnc', hvo: '' };
    let u = 'https://goriva.si/api/v1/search/?position=&radius=&franchise=&name=&o=';
    for (let i = 0; u && i < 60; i++) { const j = await get(u); (j.results || []).forEach(s => { const p = {}; Object.keys(s.prices || {}).forEach(k => { const v = num(s.prices[k]); if (M[k] && v > 0.3 && !p[M[k]]) p[M[k]] = v; }); S.push([String(s.pk), limpia(s.name), '', s.lat, s.lng, tc(s.address) + (s.zip_code ? ' · ' + s.zip_code : ''), '', hoyISO(), p]); }); u = j.next; }
    return S;
  } },
  HR: { nombre: 'Croacia', moneda: 'EUR', cada: 120, fuente: 'Ministarstvo gospodarstva (mzoe-gor.hr)', async datos() {
    const j = await get('https://mzoe-gor.hr/data.json', 'json', 120000);
    const VR = {}; (j.vrsta_gorivas || []).forEach(v => { VR[v.id] = String(v.vrsta_goriva || v.naziv || '').toLowerCase(); });
    const G = {}; (j.gorivos || []).forEach(g => { const n = (String(g.naziv || '') + ' ' + (VR[g.vrsta_goriva_id] || '')).toLowerCase(); G[g.id] = /autoplin|unp|lpg/.test(n) ? 'glp' : /(dizel|diesel)/.test(n) ? (/(premium|class|plus|max|v-power|ultimate|eurodiesel bs|futura|evo)/.test(n) && !/^eurodiesel$/.test(String(g.naziv).toLowerCase().trim()) ? 'dp' : 'diesel') : /(100|98)/.test(n) ? 'g98' : /(95|benzin|super)/.test(n) ? 'g95' : ''; });
    const O = {}; (j.obvezniks || []).forEach(o => { O[o.id] = limpia(o.naziv); });
    return (j.postajas || []).map(s => { let a = num(s.lat), b = num(s.long); const lat = a > 41 && a < 47 ? a : b, lon = a > 41 && a < 47 ? b : a; const p = {}; (s.cjenici || []).forEach(c => { const k = G[c.gorivo_id], v = num(c.cijena); if (k && v > 0.5 && (!p[k] || v < p[k])) p[k] = v; }); return [String(s.id), limpia(s.naziv), O[s.obveznik_id] || '', lat, lon, limpia(s.adresa), tc(s.mjesto), hoyISO(), p]; });
  } },
  IS: { nombre: 'Islandia', moneda: 'ISK', cada: 120, fuente: 'gasvaktin.is (datos abiertos)', async datos() {
    const j = await get('https://raw.githubusercontent.com/gasvaktin/gasvaktin/master/vaktin/gas.min.json');
    return (j.stations || []).map(s => [s.key, limpia(s.company) + ' · ' + limpia(s.name), limpia(s.company), s.geo.lat, s.geo.lon, limpia(s.name), '', hoyISO(), Object.assign({}, s.bensin95 ? { g95: s.bensin95 } : {}, s.diesel ? { diesel: s.diesel } : {})]);
  } },
  MX: { nombre: 'México', moneda: 'MXN', cada: 120, fuente: 'Comisión Reguladora de Energía (CRE), datos abiertos', async datos() {
    const [pl, pr] = await Promise.all([get('https://publicacionexterna.azurewebsites.net/publicaciones/places', 'text', 180000), get('https://publicacionexterna.azurewebsites.net/publicaciones/prices', 'text', 180000)]);
    const S = {}, dec = s => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    pl.split('<place ').slice(1).forEach(b => { const id = (/place_id="(\d+)"/.exec(b) || [])[1], n = (/<name>([^<]*)/.exec(b) || [])[1], x = num((/<x>([^<]*)/.exec(b) || [])[1]), y = num((/<y>([^<]*)/.exec(b) || [])[1]); if (id && x && y) S[id] = [id, tc(dec(n || '')), '', y, x, '', '', hoyISO(), {}]; });
    const M = { regular: 'g95', premium: 'g98', diesel: 'diesel' };
    pr.split('<place ').slice(1).forEach(b => { const id = (/place_id="(\d+)"/.exec(b) || [])[1], s = S[id]; if (!s) return; b.replace(/<gas_price type="(\w+)">([^<]*)</g, (m, t, v) => { if (M[t] && num(v) > 5) s[8][M[t]] = num(v); }); });
    return Object.values(S);
  } },
  AU: { nombre: 'Australia (Australia Occidental)', moneda: 'AUD', cada: 120, fuente: 'FuelWatch, Government of Western Australia', async datos() {
    const S = {}, P = [[1, 'g95'], [2, 'g95p'], [4, 'diesel'], [5, 'glp'], [6, 'g98'], [11, 'dp']];
    for (const [prod, k] of P) {
      const x = await get('https://www.fuelwatch.wa.gov.au/fuelwatch/fuelWatchRSS?Product=' + prod, 'text', 90000).catch(() => '');
      x.split('<item>').slice(1).forEach(b => { const g = t => ((new RegExp('<' + t + '>([^<]*)</' + t + '>')).exec(b) || [])[1] || ''; const n = g('trading-name'), lat = num(g('latitude')), lon = num(g('longitude')), v = num(g('price')); if (!lat || !v) return; const id = 'wa' + Math.round(lat * 1e4) + '_' + Math.round(lon * 1e4); const s = S[id] || (S[id] = [id, limpia(n), limpia(g('brand')), lat, lon, tc(g('address')), tc(g('location')), g('date'), {}]); s[8][k === 'g95p' ? 'g95' : k] = s[8][k === 'g95p' ? 'g95' : k] || Math.round(v * 10) / 1000; });
    }
    return Object.values(S);
  } },
  MD: { nombre: 'Moldavia', moneda: 'MDL', cada: 120, fuente: 'ANRE — Agenția Națională pentru Reglementare în Energetică (e-Carburanți)', async datos() {
    const L = await get('https://api.ecarburanti.anre.md/public/', 'json', 120000);
    const ll = (x, y) => [(2 * Math.atan(Math.exp(y / 6378137)) - Math.PI / 2) * 180 / Math.PI, x / 6378137 * 180 / Math.PI];
    return (L || []).map((s, i) => { const [lat, lon] = ll(s.x, s.y), p = {}; if (num(s.gasoline)) p.g95 = num(s.gasoline); if (num(s.diesel)) p.diesel = num(s.diesel); if (num(s.gpl)) p.glp = num(s.gpl); return [String(s.idno || '') + '_' + i, limpia(s.station_name) + ' · ' + tc(s.lev1 || s.lev2 || ''), limpia(s.station_name), lat, lon, [s.fullstreet, s.addrnum].filter(Boolean).join(' '), tc(s.lev1 || ''), hoyISO(), p]; });
  } },
  CA: { nombre: 'Quebec (Canadá)', moneda: 'CAD', cada: 60, fuente: 'Régie de l’énergie du Québec (regieessencequebec.ca)', async datos() {
    // GeoJSON comprimido con todas las gasolineras de Quebec; precios en céntimos de dólar canadiense («166.4¢»)
    const r = await fetch('https://regieessencequebec.ca/stations.geojson.gz', { headers: UA, signal: AbortSignal.timeout(120000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const b = Buffer.from(await r.arrayBuffer()); let t; try { t = (await import('node:zlib')).gunzipSync(b).toString(); } catch (e) { t = b.toString(); }
    const M = { 'Régulier': 'g95', 'Super': 'g98', 'Diesel': 'diesel' };
    return (JSON.parse(t).features || []).map(f => { const p = f.properties || {}, [lon, lat] = (f.geometry || {}).coordinates || [], pr = {};
      (p.Prices || []).forEach(x => { const k = M[x.GasType], v = num(String(x.Price || '').replace(/[^0-9.,]/g, '')); if (k && x.IsAvailable !== false && v > 50) pr[k] = +(v / 100).toFixed(3); });
      if (!lat || !Object.keys(pr).length) return null;
      // El nombre suele ser la razón social («2642-4101 Québec Inc.»): se muestra la marca y la ciudad
      const dir = limpia(p.Address || ''), ciudad = dir.includes(',') ? dir.slice(dir.lastIndexOf(',') + 1).trim() : '', n = limpia(p.Name), raro = /^\d{3,}|\binc\.?$|\bltée$|\bltd\.?$/i.test(n);
      return ['qc' + Math.round(lat * 1e4) + '_' + Math.round(lon * 1e4), (raro && p.brand ? limpia(p.brand) : n) + (ciudad ? ' · ' + ciudad : ''), limpia(p.brand || ''), lat, lon, dir, ciudad, hoyISO(), pr];
    }).filter(Boolean);
  } },
  // Pendientes: DE (Tankerkönig, necesita una clave gratuita: TANKERKOENIG_KEY), AU-NSW y Tasmania (clave de api.nsw.gov.au),
  // Rumanía no se añade: no publica datos abiertos de precios por gasolinera (solo su web monitorulpreturilor.info)
  DE: { nombre: 'Alemania', moneda: 'EUR', cada: 60, fuente: 'Tankerkönig (MTS-K del Bundeskartellamt), CC BY 4.0', clave: 'TANKERKOENIG_KEY', async datos() {
    const K = process.env.TANKERKOENIG_KEY; if (!K) throw new Error('falta TANKERKOENIG_KEY');
    // Rejilla de puntos cada ~45 km con radio 25 km (el máximo de la API) por toda Alemania
    const P = []; for (let la = 47.3; la <= 55.0; la += 0.4) for (let lo = 5.9; lo <= 15.0; lo += 0.6) P.push([la, lo]);
    const S = {};
    await enParalelo(P, 2, async ([la, lo]) => { const j = await get(`https://creativecommons.tankerkoenig.de/json/list.php?lat=${la}&lng=${lo}&rad=25&sort=dist&type=all&apikey=${K}`, 'json', 30000, 2); (j.stations || []).forEach(s => { const p = {}; if (s.e5) p.g95 = s.e5; if (s.e10) p.g95e10 = s.e10; if (s.diesel) p.diesel = s.diesel; S[s.id] = [s.id, limpia(s.name), limpia(s.brand), s.lat, s.lng, tc(s.street) + ' ' + (s.houseNumber || '').trim() + (s.postCode ? ' · ' + s.postCode : ''), tc(s.place), hoyISO(), p]; }); await sleep(400); });
    return Object.values(S);
  } },
};

// ---------- Guardar por casillas ----------
function guardar(cc, P, filas) {
  // Precios absurdos fuera: lejos de la mediana del país (errores de la fuente) o de hace más de 45 días
  const med = {}, todos = {}; filas.forEach(r => { if (r && r[8]) Object.keys(r[8]).forEach(f => { (todos[f] || (todos[f] = [])).push(r[8][f]); }); });
  Object.keys(todos).forEach(f => { const v = todos[f].sort((x, y) => x - y); med[f] = v[Math.floor(v.length / 2)]; });
  const viejo = new Date(Date.now() - 45 * 864e5).toISOString().slice(0, 10);
  filas.forEach(r => { if (!r || !r[8]) return; Object.keys(r[8]).forEach(f => { const v = r[8][f]; if (!(v >= med[f] * 0.6 && v <= med[f] * 1.6)) delete r[8][f]; }); if (/^\d{4}-\d\d-\d\d/.test(r[7] || '') && r[7].slice(0, 10) < viejo) r[8] = {}; });
  const ok = filas.filter(r => r && isFinite(r[3]) && isFinite(r[4]) && Math.abs(r[3]) > 0.5 && Object.keys(r[8] || {}).length);
  if (ok.length < 5) throw new Error('solo ' + ok.length + ' gasolineras con precio');
  const T = {}, sum = {}, n = {};
  ok.forEach(r => { r[3] = Math.round(r[3] * 1e5) / 1e5; r[4] = Math.round(r[4] * 1e5) / 1e5; const k = Math.floor(r[3]) + '_' + Math.floor(r[4]); (T[k] || (T[k] = [])).push(r); Object.keys(r[8]).forEach(f => { sum[f] = (sum[f] || 0) + r[8][f]; n[f] = (n[f] || 0) + 1; }); });
  // Se borran las casillas viejas que ya no tienen gasolineras
  fs.readdirSync(DIR).filter(f => f.startsWith('pais-' + cc + '-') && !f.startsWith('pais-' + cc + '-h-')).forEach(f => fs.unlinkSync(path.join(DIR, f)));
  const at = Date.now();
  Object.keys(T).forEach(k => fs.writeFileSync(path.join(DIR, `pais-${cc}-${k}.json`), JSON.stringify({ v: 1, at, s: T[k] })));
  const medias = {}; Object.keys(sum).forEach(f => { if (n[f] >= 3) medias[f] = Math.round(sum[f] / n[f] * 1000) / 1000; });
  const cas = {}; Object.keys(T).forEach(k => { cas[k] = T[k].length; });
  fs.writeFileSync(path.join(DIR, `pais-${cc}.json`), JSON.stringify({ v: 1, pais: cc, nombre: P.nombre, moneda: P.moneda, fuente: P.fuente, at, n: ok.length, medias, casillas: cas }));
  try { guardarHist(cc, T); } catch (e) { console.log('  (historial de ' + cc + ' no guardado: ' + e.message.slice(0, 120) + ')'); }
  return ok.length;
}

// ---------- Historial diario por casilla ----------
// { v, f, ids, d: { día: 'cambios' } }: celdas = gasolinera × 4 carburantes (g95, diesel, g98, dp) en milésimas; cada día
// solo lo que cambia respecto al anterior («salto:diferencia» en base 36), igual que espejoh-CC de España. Si una
// casilla se queda sin gasolineras, su historial se conserva (los días viejos se van borrando solos).
const HF = ['g95', 'diesel', 'g98', 'dp'], HDIAS = 120;
const milH = v => v > 0 ? Math.round(v * 1000) : 0;
function descodificarH(h) {
  const out = {}; if (!h || !h.ids || !h.d) return out;
  const cur = new Array(h.ids.length * 4).fill(0);
  Object.keys(h.d).sort().forEach(k => {
    let pos = 0; if (h.d[k]) h.d[k].split(',').forEach(tok => { const c = tok.indexOf(':'); if (c >= 0) { pos += parseInt(tok.slice(0, c), 36); tok = tok.slice(c + 1); } cur[pos] += parseInt(tok, 36); pos++; });
    const row = {}; h.ids.forEach((id, i) => { const v = cur.slice(i * 4, i * 4 + 4); if (v.some(Boolean)) row[id] = v; });
    out[k] = row;
  });
  return out;
}
function codificarH(dias) {
  const keys = Object.keys(dias).sort(), ids = [], vis = new Set();
  keys.forEach(k => Object.keys(dias[k]).forEach(id => { if (!vis.has(id)) { vis.add(id); ids.push(id); } }));
  const prev = new Array(ids.length * 4).fill(0), d = {};
  keys.forEach(k => {
    const row = dias[k], out = []; let gap = 0;
    ids.forEach((id, i) => { const v = row[id] || []; for (let j = 0; j < 4; j++) { const x = v[j] || 0, c = i * 4 + j, dl = x - prev[c]; if (dl) { out.push((gap ? gap.toString(36) + ':' : '') + dl.toString(36)); gap = 0; prev[c] = x; } else gap++; } });
    d[k] = out.join(',');
  });
  return { ids, d };
}
function guardarHist(cc, T) {
  const hoy = new Date().toISOString().slice(0, 10), lim = new Date(Date.now() - HDIAS * 864e5).toISOString().slice(0, 10);
  Object.keys(T).forEach(k => {
    const fh = path.join(DIR, `pais-${cc}-h-${k}.json`);
    let viejo = null; try { viejo = JSON.parse(fs.readFileSync(fh, 'utf8')); } catch (e) { /* primera vez */ }
    const dias = descodificarH(viejo), fila = {};
    T[k].forEach(r => { const v = HF.map(c => milH(r[8][c])); if (v.some(Boolean)) fila[String(r[0])] = v; });
    dias[hoy] = fila; // la última lectura del día se queda como la del día
    Object.keys(dias).forEach(x => { if (x < lim) delete dias[x]; });
    const h = codificarH(dias);
    fs.writeFileSync(fh, JSON.stringify({ v: 1, pais: cc, f: HF, at: Date.now(), ids: h.ids, d: h.d }));
  });
}

const estadoF = path.join(DIR, 'pais-estado.json');
const estado = fs.existsSync(estadoF) ? JSON.parse(fs.readFileSync(estadoF, 'utf8')) : {};
const pedidos = (process.argv[2] || '').split(',').filter(Boolean);
for (const cc of Object.keys(PAISES)) {
  const P = PAISES[cc], e = estado[cc] || {};
  if (pedidos.length ? pedidos.indexOf(cc) < 0 : (e.ok && Date.now() - e.ok < (P.cada - 5) * 60000)) continue;
  if (P.clave && !process.env[P.clave] && !pedidos.length) { estado[cc] = Object.assign(e, { error: 'falta la clave ' + P.clave, intento: Date.now() }); continue; }
  const t0 = Date.now();
  try {
    const n = guardar(cc, P, await P.datos());
    estado[cc] = { ok: Date.now(), n, seg: Math.round((Date.now() - t0) / 1000) };
    console.log(`✓ ${cc} ${P.nombre}: ${n} gasolineras (${estado[cc].seg} s)`);
  } catch (err) {
    estado[cc] = Object.assign(e, { error: String(err && err.message || err).slice(0, 200), intento: Date.now() });
    console.log(`✗ ${cc} ${P.nombre}: ${estado[cc].error}`);
  }
}
fs.writeFileSync(estadoF, JSON.stringify(estado, null, 1));
