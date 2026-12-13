// GasolCitys 2.3 — Servicios y regiones de las gasolineras de otros países (complemento de paises.mjs).
// Genera ESPEJO_DIR/extra-XX.json:
//   { v, pais, fecha, fuente, R: [[región, lat, lon, sur, oeste, norte, este]], r: { id: nº de región }, s: { id: 'tienda,lavado,…' } }
// · Regiones: límites administrativos abiertos de geoBoundaries (www.geoboundaries.org), comprobando en qué región cae cada
//   gasolinera. En Quebec, la región que publica la propia Régie de l'énergie.
// · Servicios: los oficiales donde la fuente los publica (Francia, Portugal, Croacia, Australia Occidental) y, además, los de
//   la gasolinera en OpenStreetMap (tienda, lavado, aseos, aire, cajero, AdBlue, bar o restaurante), igual que en España.
// Cambian poco: cada ejecución actualiza SOLO el país cuyo fichero es más antiguo (si tiene más de 30 días), para no alargar
// la lista de precios. Uso: node extras-paises.mjs [XX] (con XX, ese país aunque esté al día).
// © 2026 Beatriz Gil Moreno y Carlos Nieto Navas. Todos los derechos reservados.
import fs from 'node:fs';
import path from 'node:path';

const DIR = process.env.ESPEJO_DIR || 'pub';
const UA = { 'User-Agent': 'Mozilla/5.0 (GasolCitys; +https://gasolcitys.com)', Accept: '*/*' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(url, tipo = 'json', ms = 120000, intentos = 3, opts = {}) {
  let e;
  for (let i = 0; i < intentos; i++) {
    try { const r = await fetch(url, Object.assign({ headers: UA, signal: AbortSignal.timeout(ms) }, opts)); if (!r.ok) throw new Error('HTTP ' + r.status); return tipo === 'json' ? await r.json() : tipo === 'buf' ? Buffer.from(await r.arrayBuffer()) : await r.text(); }
    catch (x) { e = x; await sleep(3000 * (i + 1)); }
  }
  throw e;
}
const km = (a, b, c, d) => { const r = x => x * Math.PI / 180, dl = r(c - a), dg = r(d - b), s = Math.sin(dl / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(dg / 2) ** 2; return 12742 * Math.asin(Math.sqrt(s)); };

// [ISO3, nivel] de geoBoundaries por país (lo más parecido a nuestras provincias). CA: región de la propia fuente.
const GB = { FR: ['FRA', 'ADM2'], PT: ['PRT', 'ADM1'], IT: ['ITA', 'ADM2'], AT: ['AUT', 'ADM1'], GB: ['GBR', 'ADM2'], SI: ['SVN', 'ADM2'], HR: ['HRV', 'ADM1'], IS: ['ISL', 'ADM1'], MD: ['MDA', 'ADM1'], MX: ['MEX', 'ADM1'], AU: ['AUS', 'ADM2'], DE: ['DEU', 'ADM1'] };
const ISO2 = { FR: 'FR', PT: 'PT', IT: 'IT', AT: 'AT', GB: 'GB', SI: 'SI', HR: 'HR', IS: 'IS', MD: 'MD', MX: 'MX', AU: 'AU', DE: 'DE', CA: 'CA' };

// ---------- Gasolineras ya publicadas por paises.mjs ----------
async function gasolineras(cc) {
  const lee = async n => { const f = path.join(DIR, n + '.json'); if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8')); return get('https://gasolcitys.github.io/precios/' + n + '.json'); };
  const I = await lee('pais-' + cc); const out = [];
  for (const k of Object.keys(I.casillas || {})) { try { const t = await lee('pais-' + cc + '-' + k); (t.s || []).forEach(r => out.push({ id: String(r[0]), lat: r[3], lon: r[4], nombre: r[1] || '' })); } catch (e) {} }
  return out;
}

// ---------- Regiones (punto en polígono) ----------
function enAnillo(x, y, A) { let d = false; for (let i = 0, j = A.length - 1; i < A.length; j = i++) { const xi = A[i][0], yi = A[i][1], xj = A[j][0], yj = A[j][1]; if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) d = !d; } return d; }
function enPoligono(x, y, P) { if (!enAnillo(x, y, P[0])) return false; for (let k = 1; k < P.length; k++) if (enAnillo(x, y, P[k])) return false; return true; }
async function regionesGB(cc, G) {
  const [iso, nivel] = GB[cc], meta = await get(`https://www.geoboundaries.org/api/current/gbOpen/${iso}/${nivel}/`);
  const gj = await get(meta.simplifiedGeometryGeoJSON || meta.gjDownloadURL, 'json', 300000);
  const Z = (gj.features || []).map(f => { const g = f.geometry || {}, polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []; let s = 90, w = 180, n = -90, e = -180, sx = 0, sy = 0, k = 0; polys.forEach(p => p[0].forEach(([x, y]) => { s = Math.min(s, y); n = Math.max(n, y); w = Math.min(w, x); e = Math.max(e, x); sx += x; sy += y; k++; })); return { nombre: String((f.properties || {}).shapeName || '').trim(), polys, b: [s, w, n, e], c: [sy / (k || 1), sx / (k || 1)] }; }).filter(z => z.nombre && z.polys.length);
  const r = {}, usadas = new Map();
  G.forEach(g => {
    let z = Z.find(q => g.lat >= q.b[0] && g.lat <= q.b[2] && g.lon >= q.b[1] && g.lon <= q.b[3] && q.polys.some(p => enPoligono(g.lon, g.lat, p)));
    if (!z) { let best = null; Z.forEach(q => { const d = km(g.lat, g.lon, q.c[0], q.c[1]); if (!best || d < best.d) best = { d, q }; }); if (best && best.d < 40) z = best.q; } // en la costa, el límite simplificado puede quedarse corto
    if (!z) return;
    if (!usadas.has(z)) usadas.set(z, usadas.size); r[g.id] = usadas.get(z);
  });
  const R = []; usadas.forEach((i, z) => { R[i] = [z.nombre, +z.c[0].toFixed(4), +z.c[1].toFixed(4)].concat(z.b.map(v => +v.toFixed(3))); });
  return { R, r, fuente: 'geoBoundaries (' + (meta.boundaryLicense || 'licencia abierta') + ', ' + (meta.boundarySource || '') + ')' };
}

// ---------- Servicios oficiales ----------
const SVC_FR = [[/boutique|alimentaire/i, 'tienda'], [/lavage|laverie auto/i, 'lavado'], [/toilettes/i, 'aseos'], [/gonflage/i, 'aire'], [/\bdab\b|distributeur automatique de billets/i, 'cajero'], [/restauration|bar/i, 'restaurante'], [/adblue/i, 'adblue']];
const SVC_PT = [[/loja/i, 'tienda'], [/lavagem/i, 'lavado'], [/\bwc\b/i, 'aseos'], [/ar\b|calibragem|pneus/i, 'aire'], [/multibanco|atm/i, 'cajero'], [/restaura|bar|cafetaria/i, 'restaurante'], [/adblue/i, 'adblue']];
const SVC_HR = [[/trgovina/i, 'tienda'], [/praonica/i, 'lavado'], [/\bwc\b/i, 'aseos'], [/bankomat/i, 'cajero'], [/restoran|caffe|bar/i, 'restaurante'], [/adblue/i, 'adblue'], [/zrak|tlak/i, 'aire']];
const SVC_AU = [[/convenience|store|shop/i, 'tienda'], [/car ?wash/i, 'lavado'], [/toilet/i, 'aseos'], [/\bair\b/i, 'aire'], [/atm/i, 'cajero'], [/caf[eé]|restaurant|food/i, 'restaurante'], [/adblue/i, 'adblue']];
const mapea = (txt, T) => { const S = new Set(); T.forEach(([re, k]) => { if (re.test(txt)) S.add(k); }); return S; };
async function oficiales(cc, G) {
  const out = {};
  if (cc === 'FR') {
    const L = await get('https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/prix-des-carburants-en-france-flux-instantane-v2/exports/json?select=id,services_service', 'json', 240000);
    L.forEach(s => { const S = mapea([].concat(s.services_service || []).join(' | '), SVC_FR); if (S.size) out[String(s.id)] = S; });
  } else if (cc === 'HR') {
    const j = await get('https://mzoe-gor.hr/data.json', 'json', 180000), O = {}; (j.opcijas || []).forEach(o => { O[o.id] = o.naziv; });
    (j.postajas || []).forEach(s => { const S = mapea((s.opcije || []).map(o => O[o.opcija_id || o.id] || '').join(' | '), SVC_HR); if (S.size) out[String(s.id)] = S; });
  } else if (cc === 'AU') {
    const x = await get('https://www.fuelwatch.wa.gov.au/fuelwatch/fuelWatchRSS?Product=1', 'text', 120000);
    x.split('<item>').slice(1).forEach(b => { const g = t => ((new RegExp('<' + t + '>([^<]*)</' + t + '>')).exec(b) || [])[1] || ''; const lat = +g('latitude'), lon = +g('longitude'); if (!lat) return; const S = mapea(g('site-features').split(', Open')[0], SVC_AU); if (S.size) out['wa' + Math.round(lat * 1e4) + '_' + Math.round(lon * 1e4)] = S; });
  } else if (cc === 'PT') {
    let i = 0; const ids = G.map(g => g.id), fin = Date.now() + 4 * 60000; // como mucho 4 minutos: lo que falte, en la próxima revisión
    await Promise.all(Array.from({ length: 6 }, async () => { while (i < ids.length && Date.now() < fin) { const id = ids[i++]; try { const j = await get('https://precoscombustiveis.dgeg.gov.pt/api/PrecoComb/GetDadosPosto?id=' + id, 'json', 30000, 2); const S = mapea(((j.resultado || {}).Servicos || []).map(s => s.Descritivo).join(' | '), SVC_PT); if (S.size) out[id] = S; } catch (e) {} } }));
  }
  return out;
}

// ---------- Servicios en OpenStreetMap (etiquetas de la propia gasolinera) ----------
async function osm(cc) {
  const q = `[out:json][timeout:900];area["ISO3166-1"="${ISO2[cc]}"][admin_level=2]->.a;nwr[amenity=fuel](area.a);out tags center;`;
  const M = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
  // Tope de tiempo total (OSM_MAX_MIN, 7 min por defecto) para no alargar la lista de precios; si no llega, se repite a los 2 días
  const fin = Date.now() + (+process.env.OSM_MAX_MIN || 7) * 60000;
  for (let i = 0; i < 6 && Date.now() < fin - 30000; i++) {
    try { const j = await get(M[i % M.length], 'json', Math.max(30000, fin - Date.now()), 1, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: Object.assign({ 'Content-Type': 'application/x-www-form-urlencoded' }, UA) }); if (j && j.elements) return j.elements; } catch (e) { console.log('  Overpass:', e.message.slice(0, 80)); }
    if (Date.now() < fin - 50000) await sleep(20000);
  }
  return [];
}
function osmServicios(E) {
  const yes = v => v && v !== 'no';
  return E.map(x => { const t = x.tags || {}, S = new Set(), la = x.center ? x.center.lat : x.lat, lo = x.center ? x.center.lon : x.lon;
    if (yes(t.shop)) S.add('tienda'); if (yes(t.car_wash)) S.add('lavado'); if (yes(t.compressed_air)) S.add('aire'); if (yes(t.toilets)) S.add('aseos');
    if (yes(t.restaurant) || yes(t.food) || yes(t.cafe) || yes(t.bar)) S.add('restaurante'); if (yes(t['fuel:adblue'])) S.add('adblue'); if (yes(t.atm)) S.add('cajero');
    return { la, lo, S }; }).filter(o => o.la != null && o.S.size);
}

async function uno(cc) {
  console.log('· ' + cc);
  const G = await gasolineras(cc); if (!G.length) throw new Error('sin gasolineras');
  // Regiones
  let RG;
  if (cc === 'CA') {
    const z = await get('https://regieessencequebec.ca/stations.geojson.gz', 'buf', 120000); let txt; try { txt = (await import('node:zlib')).gunzipSync(z).toString(); } catch (e) { txt = z.toString(); }
    const F = JSON.parse(txt).features || [], nom = {}, R = [], r = {}, idx = {};
    F.forEach(f => { const [lo, la] = f.geometry.coordinates; if (!(Math.abs(la) > 1 && Math.abs(lo) > 1)) return; const id = 'qc' + Math.round(la * 1e4) + '_' + Math.round(lo * 1e4), n = String(f.properties.Region || '').trim(); if (!n || /hors MRC/i.test(n)) return; /* «Municipalités hors MRC» no es una región */ if (!(n in idx)) { idx[n] = R.length; R.push([n, la, lo, la, lo, la, lo]); } const q = R[idx[n]]; q[3] = Math.min(q[3], la); q[4] = Math.min(q[4], lo); q[5] = Math.max(q[5], la); q[6] = Math.max(q[6], lo); r[id] = idx[n]; nom[n] = (nom[n] || 0) + 1; });
    R.forEach(q => { q[1] = +((q[3] + q[5]) / 2).toFixed(4); q[2] = +((q[4] + q[6]) / 2).toFixed(4); });
    RG = { R, r, fuente: 'Régie de l’énergie du Québec' };
  } else RG = await regionesGB(cc, G);
  // Servicios: oficiales + OpenStreetMap (gasolinera de OSM a menos de 120 m)
  const S = {};
  let ofi = {}; try { ofi = await oficiales(cc, G); } catch (e) { console.log('  oficiales: ' + e.message.slice(0, 80)); }
  Object.keys(ofi).forEach(id => { S[id] = new Set(ofi[id]); });
  const E = await osm(cc), O = osmServicios(E), cel = {};
  O.forEach(o => { const k = Math.floor(o.la * 50) + '_' + Math.floor(o.lo * 50); (cel[k] || (cel[k] = [])).push(o); });
  let nOsm = 0;
  G.forEach(g => { const a = Math.floor(g.lat * 50), b = Math.floor(g.lon * 50); let best = null; for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) (cel[(a + i) + '_' + (b + j)] || []).forEach(o => { const d = km(g.lat, g.lon, o.la, o.lo); if (d < 0.12 && (!best || d < best.d)) best = { d, o }; }); if (best) { nOsm++; const s = S[g.id] || (S[g.id] = new Set()); best.o.S.forEach(x => s.add(x)); } });
  const s = {}; Object.keys(S).forEach(id => { if (S[id].size) s[id] = Array.from(S[id]).sort().join(','); });
  const fuente = 'Regiones: ' + RG.fuente + '. Servicios: ' + (Object.keys(ofi).length ? 'fuente oficial del país y ' : '') + '© colaboradores de OpenStreetMap (ODbL).';
  fs.writeFileSync(path.join(DIR, 'extra-' + cc + '.json'), JSON.stringify({ v: 1, pais: cc, fecha: new Date().toISOString().slice(0, 10), osm: E.length > 0, fuente, R: RG.R, r: RG.r, s }));
  console.log(`  ${G.length} gasolineras · ${RG.R.length} regiones (${Object.keys(RG.r).length} asignadas) · servicios: ${Object.keys(s).length} (oficiales ${Object.keys(ofi).length}, OSM ${nOsm})`);
}

const pedido = process.argv[2];
const paises = Object.keys(ISO2).filter(cc => fs.existsSync(path.join(DIR, 'pais-' + cc + '.json')) || pedido === cc);
let toca = pedido ? [pedido] : paises.map(cc => { const f = path.join(DIR, 'extra-' + cc + '.json'); let d = '0000', o = false; try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); d = j.fecha || d; o = j.osm !== false; } catch (e) {} return [cc, d, o]; }).filter(([, d, o]) => d < new Date(Date.now() - (o ? 30 : 2) * 864e5).toISOString().slice(0, 10)) /* si OpenStreetMap no respondió, se repite a los 2 días */.sort((a, b) => a[1] < b[1] ? -1 : 1).slice(0, 1).map(x => x[0]);
if (!toca.length) { console.log('Servicios y regiones al día.'); process.exit(0); }
for (const cc of toca) { try { await uno(cc); } catch (e) { console.log('  ' + cc + ': ' + e.message.slice(0, 160)); process.exitCode = 1; } }
