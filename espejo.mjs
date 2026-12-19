// GasolCitys — COPIA DE RESPALDO de los precios oficiales (GitHub Actions, cada hora, sin dependencias).
// © 2026 Beatriz Gil Moreno y Carlos Nieto Navas. Todos los derechos reservados.
//
// Para qué sirve: si el servicio de precios del Ministerio (ServiciosRESTCarburantes) se cae, como el 02/12/2026, la app
// sigue enseñando precios oficiales recientes leyéndolos de aquí. Se ejecuta en el repositorio PÚBLICO gasolcitys/precios
// (sin coste de minutos) y la lista se sirve con GitHub Pages: https://gasolcitys.github.io/precios/espejo-05.json.
// Este fichero y motor/xls.mjs son el original: si se cambian, hay que copiarlos también en ese repositorio.
//
// Cada ejecución:
//   1. Precios de hoy de TODA España. Primero el servicio REST del Ministerio (una sola descarga); si no responde, el
//      listado horario del Geoportal de gasolineras, que es del mismo Ministerio pero de otro servidor
//      (preciosEESS_es.xls). Se publica un fichero compacto por provincia: espejo-CC.json.
//      Si las dos fuentes fallan, NO se toca nada: se queda la última copia buena.
//   2. Histórico para la previsión: espejoh-CC.json con 63 días seguidos y 4 muestras por mes (días 3, 10, 17 y 24)
//      desde enero de 2025 (gasolina 95, diésel, gasolina 98 y diésel premium), lo mismo que la app descarga día a día.
//      Se completa poco a poco (unos días por ejecución) con el histórico oficial del Ministerio.
//   2b. Histórico PROPIO (desde el 04/12/2026, porque el histórico del Ministerio dejó de responder): cada ejecución anota
//      los precios del día en espejoh-CC y en un archivo permanente por provincia y mes (archivo-CC-AAAA-MM.json).
//   3. espejo-estado.json: fecha y fuente de la última copia y días que ya tiene el histórico.
//
// Variables de entorno:
//   ESPEJO_DIR                carpeta donde se leen y escriben los ficheros (la que publica GitHub Pages)
//   FIREBASE_SERVICE_ACCOUNT  (opcional) JSON de la cuenta de servicio: publica además en Firebase (colección «public»).
//                             Sin ESPEJO_DIR, Firebase es el único destino.
//   MAX_DIAS_HIST             días de histórico que se descargan en cada ejecución (8 por defecto; 0 = ninguno)
//   MINISTERIO_TLS_LAXO=1     solo si el servidor del Ministerio da error de certificado
//   MINISTERIO_URL, GEOPORTAL_URL, FIRESTORE_URL, TOKEN_URL, HOY (AAAA-MM-DD)   (pruebas) otras direcciones y fechas
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import http from 'node:http';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { leerXls } from './xls.mjs';

const env = process.env;
const URLS = {
  // Desde el 02/12/2026 el servicio del Ministerio está en energia.serviciosmin.gob.es (minetur da 503); se prueba también la antigua.
  ministerio: env.MINISTERIO_URL || 'https://energia.serviciosmin.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/',
  ministerioAntiguo: 'https://sedeaplicaciones.minetur.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/',
  geoportal: env.GEOPORTAL_URL || 'https://geoportalgasolineras.es/geoportal/',
  // 19/12/2026: el mismo Geoportal oficial, en el servidor del Ministerio. Sigue dando precios cuando geoportalgasolineras.es da 503.
  geoportal2: env.GEOPORTAL2_URL || 'https://geoportal.minetur.gob.es/geoportal/',
  relevo: env.RELEVO_URL || 'https://gasolcitys.netlify.app/.netlify/functions/geoportal',
  token: env.TOKEN_URL || 'https://oauth2.googleapis.com/token',
  firestore: env.FIRESTORE_URL || 'https://firestore.googleapis.com/v1/'
};
const DIR = env.ESPEJO_DIR ? path.resolve(env.ESPEJO_DIR) : null;
const MAX_HIST = env.MAX_DIAS_HIST != null && env.MAX_DIAS_HIST !== '' ? +env.MAX_DIAS_HIST : 8;
const DIARIOS = 63, MUESTRAS = [3, 10, 17, 24], DESDE_MES = '2025-01', LIMITE = 950000;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const aviso = m => { log('AVISO:', m); if (env.GITHUB_ACTIONS) console.log('::warning::' + m); };

// ---------- HTTP (con gzip) ----------
function request(url, { method = 'GET', headers = {}, body = null, laxo = false, timeout = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url), mod = u.protocol === 'http:' ? http : https;
    const req = mod.request(u, { method, headers: Object.assign({ 'User-Agent': 'GasolCitys/1.0 (+https://gasolcitys.netlify.app)', Accept: 'application/json, */*', 'Accept-Encoding': 'gzip, deflate' }, headers), rejectUnauthorized: !laxo, timeout }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.resume(); return resolve(request(new URL(res.headers.location, url).href, { method, headers, body, laxo, timeout })); }
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => {
        let buf = Buffer.concat(chunks);
        try { const ce = res.headers['content-encoding']; if (ce === 'gzip') buf = zlib.gunzipSync(buf); else if (ce === 'deflate') buf = zlib.inflateSync(buf); } catch (e) { return reject(e); }
        if (res.statusCode >= 400) reject(Object.assign(new Error(res.statusCode + ' ' + url.split('?')[0] + ' ' + buf.toString('utf8', 0, 160).replace(/\s+/g, ' ')), { status: res.statusCode }));
        else resolve(buf);
      });
    });
    req.on('timeout', () => req.destroy(new Error('tiempo agotado ' + url.split('?')[0])));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
async function getJSON(url, opts) {
  // Si la dirección nueva del Ministerio falla, se prueba la antigua (y al revés no hace falta: la nueva es la buena)
  if (url.startsWith(URLS.ministerio) && URLS.ministerioAntiguo) { try { return await getJSON1(url, opts); } catch (e) { const u = URLS.ministerioAntiguo + url.slice(URLS.ministerio.length); try { return JSON.parse((await request(u, opts)).toString('utf8')); } catch (e2) { throw e; } } }
  return getJSON1(url, opts);
}
async function getJSON1(url, opts) {
  try { return JSON.parse((await request(url, opts)).toString('utf8')); }
  catch (e) {
    if (/certificate|CERT|self.signed|issuer/i.test(e.message) && env.MINISTERIO_TLS_LAXO === '1' && url.startsWith(URLS.ministerio)) return JSON.parse((await request(url, Object.assign({}, opts, { laxo: true }))).toString('utf8'));
    throw e;
  }
}

// ---------- fechas (hora de Madrid) ----------
const partesMadrid = t => Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(t)).map(x => [x.type, x.value]));
const HOY = env.HOY || (p => `${p.year}-${p.month}-${p.day}`)(partesMadrid(Date.now()));
const addDays = (k, n) => { const d = new Date(k + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
// «02/12/2026 21:35:12» (hora de Madrid) → milisegundos
function epochMadrid(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s || ''); if (!m) return 0;
  const guess = Date.UTC(+m[3], +m[2] - 1, +m[1], +m[4], +m[5], +(m[6] || 0)), p = partesMadrid(guess);
  const off = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute) - Math.floor(guess / 60000) * 60000;
  return guess - off;
}

// ---------- Firebase (Firestore REST con cuenta de servicio) o carpeta local ----------
const b64u = b => Buffer.from(b).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
let SA = null, TOK = null;
async function token() {
  if (TOK) return TOK;
  const now = Math.floor(Date.now() / 1000);
  const unsigned = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' + b64u(JSON.stringify({ iss: SA.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: URLS.token, iat: now, exp: now + 3600 }));
  const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(SA.private_key);
  const res = JSON.parse((await request(URLS.token, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + unsigned + '.' + b64u(sig) })).toString('utf8'));
  return (TOK = res.access_token);
}
const docUrl = n => `${URLS.firestore}projects/${SA.project_id}/databases/(default)/documents/public/${n}`;
async function leer(nombre) {
  if (DIR) { try { return JSON.parse(fs.readFileSync(path.join(DIR, nombre + '.json'), 'utf8')); } catch (e) { return null; } }
  try { const j = JSON.parse((await request(docUrl(nombre), { headers: { Authorization: 'Bearer ' + await token() } })).toString('utf8')); return j.fields && j.fields.json ? JSON.parse(j.fields.json.stringValue) : null; }
  catch (e) { if (e.status === 404) return null; throw e; }
}
async function escribir(nombre, obj) {
  const json = JSON.stringify(obj);
  if (json.length > LIMITE) throw new Error(nombre + ' demasiado grande: ' + json.length);
  if (DIR) { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(path.join(DIR, nombre + '.json'), json); }
  if (SA) {
    try { await request(docUrl(nombre), { method: 'PATCH', headers: { Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: { json: { stringValue: json }, generado: { timestampValue: new Date().toISOString() } } }) }); }
    catch (e) { if (!DIR) throw e; log('  Firebase no ha guardado', nombre + ':', e.message.slice(0, 80)); } // la lista de GitHub ya está guardada
  }
  return json.length;
}
async function enParalelo(items, n, fn) { let i = 0; await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const x = items[i++]; await fn(x); } })); }

// ---------- formato compacto ----------
// Documento de hoy: { v, cc, fecha, ts, t, fuente, f: [carburantes], s: [[id, rótulo, dirección, CP, municipio, lat, lon, horario, venta, [precios en milésimas, 0 = no vende]]] }
// Los carburantes van con el nombre oficial normalizado (sin «Precio », sin tildes, en minúsculas): la app los traduce igual que la respuesta del Ministerio.
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const ALIAS = { bgnc: 'biogas natural comprimido', bgnl: 'biogas natural licuado' }; // así se llaman en el listado del Geoportal
const campo = k => { const n = norm(k.replace(/^precio\s+/i, '')); return ALIAS[n] || n; };
const num = s => s === '' || s == null ? NaN : typeof s === 'number' ? s : parseFloat(String(s).replace(',', '.'));
const mil = v => v > 0 && v < 20 ? Math.round(v * 1000) : 0;
const cp2 = s => String(s || '').trim().padStart(5, '0').slice(0, 2);
function docProvincia(cc, filas, fecha, fuente, t) {
  const usados = new Set(); filas.forEach(r => Object.keys(r.p).forEach(k => usados.add(k)));
  const f = Array.from(usados).sort();
  const s = filas.sort((a, b) => a.id - b.id).map(r => { const p = f.map(k => r.p[k] || 0); while (p.length && !p[p.length - 1]) p.pop(); return [r.id, r.rot, r.dir, r.cp, r.mun, r.lat, r.lon, r.hor, r.venta, p]; });
  return { v: 1, cc, fecha, ts: epochMadrid(fecha), t, fuente, f, s };
}
const okCoord = (lat, lon) => lat > 27 && lat < 44.5 && lon > -18.5 && lon < 4.6;
const r6 = v => Math.round(v * 1e6) / 1e6;

// ---------- 1a. servicio REST del Ministerio (toda España en una descarga) ----------
async function desdeRest() {
  const t = Date.now(), j = await getJSON(URLS.ministerio + 'EstacionesTerrestres/', { timeout: 180000 });
  const lista = j && j.ListaEESSPrecio; if (!Array.isArray(lista)) throw new Error('respuesta no válida');
  const porProv = {};
  lista.forEach(e => {
    const p = {}; Object.keys(e).forEach(k => { if (/^precio /i.test(k)) { const v = mil(num(e[k])); if (v) p[campo(k)] = v; } });
    const lat = num(e.Latitud), lon = num(e['Longitud (WGS84)']); if (!Object.keys(p).length) return;
    const cc = String(e.IDProvincia || cp2(e['C.P.'])).padStart(2, '0');
    (porProv[cc] || (porProv[cc] = [])).push({ id: +e.IDEESS, rot: (e['Rótulo'] || '').trim(), dir: (e['Dirección'] || '').trim(), cp: (e['C.P.'] || '').trim(), mun: (e.Municipio || e.Localidad || '').trim(), lat: okCoord(lat, lon) ? r6(lat) : 0, lon: okCoord(lat, lon) ? r6(lon) : 0, hor: (e.Horario || '').trim(), venta: (e['Tipo Venta'] || 'P').trim(), p });
  });
  return { fecha: j.Fecha || '', fuente: 'ministerio', t, porProv };
}

// ---------- 1b. listado horario del Geoportal (si el REST no responde) ----------
// El listado no trae el código de cada gasolinera: se reconoce por sus coordenadas (las mismas en las dos fuentes)
// con las copias anteriores; si una provincia no tiene copia, se piden sus gasolineras al buscador del Geoportal.
async function idsGeoportal(cc) {
  const j = await getJSON(URLS.geoportal + 'rest/busquedaEstaciones', { method: 'POST', headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body: JSON.stringify({ tipoEstacion: 'EESS', idProvincia: cc }), timeout: 60000 });
  return (j.estaciones || []).map(x => x.estacion).filter(Boolean).map(e => ({ id: +e.id, lat: +e.coordenadaY_dec, lon: +e.coordenadaX_dec, dir: e.direccion || '' }));
}
// El Geoportal rechaza a menudo (503) a los servidores de GitHub: si la descarga directa falla, se pide el mismo
// fichero al relevo de GasolCitys en Netlify (netlify/functions/geoportal.mjs), que lo devuelve comprimido.
async function xlsGeoportal() {
  let ultimo = null;
  // Dos intentos: directo (dos servidores) y, si no, por el relevo, con 20 s de espera. Si no va, queda el buscador (1c).
  for (let intento = 0; intento < 2; intento++) {
    if (intento) await new Promise(r => setTimeout(r, 20000 * intento));
    for (const base of [URLS.geoportal, URLS.geoportal2]) {
      try { const b = await request(base + 'resources/files/preciosEESS_es.xls', { timeout: 180000 }); if (b.length > 500000) return b; throw new Error('listado vacío (' + b.length + ' bytes)'); }
      catch (e) { ultimo = e; log('Listado de', new URL(base).host, 'no disponible:', String(e.message).slice(0, 60)); }
    }
    try {
      const j = JSON.parse((await request(URLS.relevo, { timeout: 120000 })).toString('utf8'));
      if (!j.b64) throw new Error('el relevo no trae el listado: ' + JSON.stringify(j).slice(0, 120));
      const buf = zlib.gunzipSync(Buffer.from(j.b64, 'base64')); if (buf.length < 500000) throw new Error('el relevo trae un listado vacío'); log('Relevo de Netlify: listado de ' + Math.round(buf.length / 1024) + ' KB');
      return buf;
    } catch (e) { ultimo = e; log('Relevo de Netlify sin listado (intento ' + (intento + 1) + '):', String(e.message).slice(0, 80)); }
  }
  throw ultimo;
}
async function desdeGeoportal(estado) {
  const t = Date.now(), rows = leerXls(await xlsGeoportal());
  const fechaRow = rows.find(r => r && /^fecha/i.test(String(r[0] || ''))), fecha = fechaRow ? String(fechaRow[1] || '').trim() : '';
  const hi = rows.findIndex(r => r && r[0] === 'Provincia'); if (hi < 0) throw new Error('listado del Geoportal sin cabecera');
  const H = rows[hi].map(x => String(x || '').trim()), col = n => H.findIndex(h => norm(h) === norm(n));
  const C = { cp: col('Código postal'), dir: col('Dirección'), mun: col('Municipio'), loc: col('Localidad'), lon: col('Longitud'), lat: col('Latitud'), rot: col('Rótulo'), venta: col('Tipo venta'), hor: col('Horario') };
  if (Object.values(C).some(i => i < 0)) throw new Error('listado del Geoportal con columnas desconocidas');
  const precios = H.map((h, i) => /^precio /i.test(h) ? [i, campo(h)] : null).filter(Boolean);
  const ts = epochMadrid(fecha);
  if (estado && estado.ts && ts && ts <= estado.ts) throw new Error('el listado del Geoportal (' + fecha + ') no es más nuevo que la copia guardada (' + estado.fecha + ')');
  const datos = rows.slice(hi + 1).filter(r => r && r[C.cp] != null).map(r => {
    const p = {}; precios.forEach(([i, k]) => { const v = mil(num(r[i])); if (v) p[k] = v; });
    const lat = num(r[C.lat]), lon = num(r[C.lon]);
    return { cc: cp2(r[C.cp]), rot: String(r[C.rot] || '').trim(), dir: String(r[C.dir] || '').trim(), cp: String(r[C.cp] || '').trim().padStart(5, '0'), mun: String(r[C.mun] || r[C.loc] || '').trim(), lat: okCoord(lat, lon) ? r6(lat) : 0, lon: okCoord(lat, lon) ? r6(lon) : 0, hor: String(r[C.hor] || '').trim(), venta: String(r[C.venta] || 'P').trim(), p };
  }).filter(x => Object.keys(x.p).length && x.lat);
  log('Geoportal:', datos.length, 'gasolineras con precio, listado del', fecha);
  // Códigos: coordenadas → gasolineras conocidas
  const provs = Array.from(new Set(datos.map(d => d.cc))).sort(), mapa = {}, key = (a, b) => a.toFixed(5) + ',' + b.toFixed(5);
  const add = (cc, x) => { if (!(x.id > 0) || !x.lat) return; const k = key(x.lat, x.lon); (mapa[k] || (mapa[k] = [])).push({ id: x.id, dir: norm(x.dir) }); };
  let sinCopia = [];
  await enParalelo(provs, 6, async cc => { const prev = await leer('espejo-' + cc); if (prev && prev.s) prev.s.forEach(r => add(cc, { id: r[0], lat: r[5], lon: r[6], dir: r[2] })); else sinCopia.push(cc); });
  if (sinCopia.length) { log('Sin copia anterior en', sinCopia.length, 'provincias: se piden sus gasolineras al Geoportal'); await enParalelo(sinCopia, 3, async cc => { try { (await idsGeoportal(cc)).forEach(x => add(cc, x)); } catch (e) { log('  Geoportal', cc, e.message.slice(0, 80)); } }); }
  const porProv = {}, usados = new Set(); let sinId = 0;
  datos.forEach(d => {
    const c = (mapa[key(d.lat, d.lon)] || []).filter(x => !usados.has(x.id)); if (!c.length) { sinId++; return; }
    const m = c.length > 1 ? (c.find(x => x.dir === norm(d.dir)) || c[0]) : c[0]; usados.add(m.id);
    (porProv[d.cc] || (porProv[d.cc] = [])).push(Object.assign({ id: m.id }, d));
  });
  if (sinId) log('Gasolineras del listado sin código reconocido (no se publican):', sinId);
  return { fecha, fuente: 'geoportal', t, porProv };
}

// ---------- 1c. buscador del Geoportal en el servidor del Ministerio (desde el 19/12/2026) ----------
// Es el buscador del mapa oficial: se pregunta provincia a provincia y carburante a carburante. Trae el código de cada
// gasolinera y el precio de ese momento. Son unas 600 consultas pequeñas, así que solo se usa si lo demás falla y la
// copia guardada tiene más de EDAD_BUSCADOR minutos. Se prueban los dos servidores del Geoportal.
const EDAD_BUSCADOR = +(env.EDAD_BUSCADOR || 30) * 60e3;
const PROD_BUSCADOR = { 1: 'gasolina 95 e5', 4: 'gasoleo a', 3: 'gasolina 98 e5', 5: 'gasoleo premium', 20: 'gasolina 95 e5 premium', 23: 'gasolina 95 e10', 21: 'gasolina 98 e10', 6: 'gasoleo b', 17: 'gases licuados del petroleo', 18: 'gas natural comprimido', 19: 'gas natural licuado', 26: 'adblue', 27: 'diesel renovable', 28: 'gasolina renovable' };
const PROVS = Array.from({ length: 52 }, (_, i) => String(i + 1).padStart(2, '0'));
const fechaMadrid = t => { const p = partesMadrid(t); return `${p.day}/${p.month}/${p.year} ${String(+p.hour % 24).padStart(2, '0')}:${p.minute}`; };
async function desdeBuscador(base) {
  const t = Date.now(), fecha = fechaMadrid(t);
  const pedir = async (cc, prod) => {
    let err = null;
    for (let i = 0; i < 3; i++) {
      if (i) await new Promise(r => setTimeout(r, 1500 * i));
      try {
        const j = JSON.parse((await request(base + 'rest/busquedaEstaciones', { method: 'POST', headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body: JSON.stringify({ tipoEstacion: 'EESS', idProvincia: cc, idProducto: +prod }), timeout: 30000 })).toString('utf8'));
        if (!Array.isArray(j.estaciones)) throw new Error('respuesta no válida');
        // Todas las provincias venden gasolina 95 y diésel: una lista vacía de esos dos es un fallo pasajero (pasó el 19/12/2026 a las 12:18)
        if (!j.estaciones.length && (+prod === 1 || +prod === 4)) throw new Error('lista vacía');
        return j.estaciones;
      } catch (e) { err = e; }
    }
    throw err;
  };
  if (!(await pedir('28', 1)).length) throw new Error('el buscador no da precios'); // sonda: Madrid, gasolina 95
  const porId = {}; let tareas = Object.keys(PROD_BUSCADOR).flatMap(p => PROVS.map(cc => [cc, p])), fallos = 0, mal = [];
  const pasada = () => enParalelo(tareas, 4, async ([cc, prod]) => {
    if (fallos > 25) { mal.push([cc, prod]); return; } // el servidor ha dejado de responder: no se insiste en esta pasada
    let l; try { l = await pedir(cc, prod); } catch (e) { if (e.message !== 'lista vacía') fallos++; mal.push([cc, prod]); return; }
    l.forEach(({ estacion: e, precio }) => {
      const v = mil(num(precio)); if (!e || !(+e.id > 0) || !v) return;
      const lat = +e.coordenadaY_dec, lon = +e.coordenadaX_dec, ok = okCoord(lat, lon);
      const x = porId[e.id] || (porId[e.id] = { cc, id: +e.id, rot: (e.rotulo || '').trim(), dir: (e.direccion || '').trim(), cp: (e.codPostal || '').trim(), mun: (e.municipio || e.localidad || '').trim(), lat: ok ? r6(lat) : 0, lon: ok ? r6(lon) : 0, hor: (e.horario || '').trim(), venta: (e.tipoVenta || '').trim(), p: {} });
      x.p[PROD_BUSCADOR[prod]] = v;
    });
  });
  // Hasta tres pasadas: en la segunda y la tercera solo se repite lo que ha fallado
  for (let k = 0; k < 3; k++) { if (k) { await new Promise(r => setTimeout(r, +(env.PAUSA_BUSCADOR || 20000))); tareas = mal; mal = []; fallos = 0; } await pasada(); if (!mal.length) break; log('Buscador: pasada', k + 1, '·', mal.length, 'consultas sin respuesta'); }
  fallos = mal.length;
  const porProv = {}; Object.values(porId).forEach(({ cc, ...x }) => (porProv[cc] || (porProv[cc] = [])).push(x));
  // Una provincia a la que le falta alguno de los cuatro carburantes principales no se publica: se queda con su última lista buena
  new Set(mal.filter(([, p]) => ['1', '3', '4', '5'].includes(String(p))).map(([cc]) => cc)).forEach(cc => { delete porProv[cc]; });
  log('Buscador del Geoportal:', Object.keys(porId).length, 'gasolineras en', Math.round((Date.now() - t) / 1000), 's', fallos ? '· consultas fallidas: ' + fallos : '');
  return { fecha, fuente: 'geoportal-buscador', t, porProv };
}

// ---------- 2. histórico ----------
const PF = ['gasolina 95 e5', 'gasoleo a', 'gasolina 98 e5', 'gasoleo premium'];
function diasNecesarios() {
  const out = new Set();
  for (let i = 1; i <= DIARIOS; i++) out.add(addDays(HOY, -i));
  const sig = m => { const [y, mm] = m.split('-').map(Number); return mm === 12 ? (y + 1) + '-01' : y + '-' + String(mm + 1).padStart(2, '0'); };
  for (let m = DESDE_MES; m <= HOY.slice(0, 7); m = sig(m))
    MUESTRAS.forEach(d => { const k = m + '-' + String(d).padStart(2, '0'); if (k < HOY) out.add(k); });
  return Array.from(out).sort();
}
// { ids: [códigos], d: { día: 'cambios' } }: cada día guarda solo lo que cambia respecto al anterior.
// Celdas = gasolinera × 4 carburantes, en milésimas (0 = sin precio). Cada cambio es «salto:diferencia» en base 36
// (sin «salto:» si es la celda siguiente). La app lo descodifica en D.histEspejo (src/data.js).
function codificar(dias) {
  const keys = Object.keys(dias).sort(), ids = Array.from(new Set(keys.flatMap(k => Object.keys(dias[k]).map(Number)))).sort((a, b) => a - b);
  const prev = new Array(ids.length * 4).fill(0), d = {};
  keys.forEach(k => {
    const row = dias[k], out = []; let gap = 0;
    ids.forEach((id, i) => { const v = row[id] || []; for (let j = 0; j < 4; j++) { const x = mil(v[j]), c = i * 4 + j, dl = x - prev[c]; if (dl) { out.push((gap ? gap.toString(36) + ':' : '') + dl.toString(36)); gap = 0; prev[c] = x; } else gap++; } });
    d[k] = out.join(',');
  });
  return { ids, d };
}
function descodificar(h) {
  const out = {}; if (!h || !h.ids || !h.d) return out;
  const cur = new Array(h.ids.length * 4).fill(0);
  Object.keys(h.d).sort().forEach(k => {
    let pos = 0; if (h.d[k]) h.d[k].split(',').forEach(tok => { const c = tok.indexOf(':'); if (c >= 0) { pos += parseInt(tok.slice(0, c), 36); tok = tok.slice(c + 1); } cur[pos] += parseInt(tok, 36); pos++; });
    const row = {}; h.ids.forEach((id, i) => { const v = cur.slice(i * 4, i * 4 + 4); if (v.some(Boolean)) row[id] = v.map(x => x ? x / 1000 : null); });
    out[k] = row;
  });
  return out;
}
// Días que debe tener la copia: los del histórico de la previsión (espejoh) y los últimos DIAS_ARCHIVO días del archivo
// completo (todos los carburantes). Lo que queda fuera se borra solo en cada ejecución.
const DIAS_ARCHIVO = +(env.DIAS_ARCHIVO || 400);
function diasObjetivo() { const s = new Set(diasNecesarios()); for (let i = 1; i <= DIAS_ARCHIVO; i++) s.add(addDays(HOY, -i)); return Array.from(s).sort(); }
const mesMinArchivo = () => addDays(HOY, -DIAS_ARCHIVO).slice(0, 7);
async function historico(estado) {
  const need = new Set(diasNecesarios()), obj = diasObjetivo(), tiene = new Set(estado.dias || []);
  const falta = obj.filter(k => !tiene.has(k)).reverse().slice(0, MAX_HIST);
  if (!falta.length) { log('Histórico: completo (' + tiene.size + ' días)'); return; }
  const n4 = {}, nA = {}; // día → { provincia → fila } (4 carburantes en euros / todos en milésimas)
  for (const k of falta) {
    try {
      const j = await getJSON(URLS.ministerio + `EstacionesTerrestresHist/${k.slice(8, 10)}-${k.slice(5, 7)}-${k.slice(0, 4)}`, { timeout: 180000 });
      (j.ListaEESSPrecio || []).forEach(e => {
        const p = {}; Object.keys(e).forEach(f => { if (/^precio /i.test(f)) { const v = mil(num(e[f])); if (v) p[campo(f)] = v; } });
        const cc = String(e.IDProvincia || cp2(e['C.P.'])).padStart(2, '0'), id = +e.IDEESS;
        const r4 = PF.map(f => p[f] ? p[f] / 1000 : null), rA = FA.map(f => p[f] || 0);
        if (need.has(k) && r4.some(Boolean)) ((n4[k] || (n4[k] = {}))[cc] || (n4[k][cc] = {}))[id] = r4;
        if (rA.some(Boolean)) ((nA[k] || (nA[k] = {}))[cc] || (nA[k][cc] = {}))[id] = rA;
      });
      if (nA[k]) log('Histórico', k, Object.values(nA[k]).reduce((a, r) => a + Object.keys(r).length, 0), 'gasolineras');
    } catch (e) { log('Histórico', k, 'no disponible:', e.message.slice(0, 90)); if (e.status >= 500) break; } // Ministerio caído: se reintentará
  }
  const dias = Object.keys(nA); if (!dias.length) return;
  // Histórico de la previsión (espejoh)
  const d4 = Object.keys(n4), provs4 = Array.from(new Set(d4.flatMap(k => Object.keys(n4[k])))).sort();
  await enParalelo(provs4, 6, async cc => {
    const h = descodificar(await leer('espejoh-' + cc));
    d4.forEach(k => { if (n4[k][cc]) h[k] = n4[k][cc]; });
    Object.keys(h).forEach(k => { if (!need.has(k) && k !== HOY) delete h[k]; });
    let doc = Object.assign({ v: 1, cc, t: Date.now() }, codificar(h));
    // Si no cabe en un documento (máx. 1 MB), se quitan las muestras mensuales más antiguas: la app las pedirá al Ministerio.
    while (JSON.stringify(doc).length > LIMITE) { const old = Object.keys(h).sort()[0]; delete h[old]; doc = Object.assign({ v: 1, cc, t: Date.now() }, codificar(h)); }
    await escribir('espejoh-' + cc, doc);
  });
  // Archivo completo por provincia y mes (solo los meses que entran en el periodo del archivo)
  const minM = mesMinArchivo(), grupos = {};
  dias.forEach(k => { if (k.slice(0, 7) < minM) return; Object.keys(nA[k]).forEach(cc => { (grupos[cc + '|' + k.slice(0, 7)] || (grupos[cc + '|' + k.slice(0, 7)] = [])).push(k); }); });
  await enParalelo(Object.keys(grupos).sort(), 6, async g => {
    const [cc, m] = g.split('|'); await guardarArchivo(cc, m, grupos[g].map(k => [k, nA[k][cc]]), 'ministerio');
  });
  estado.dias = Array.from(new Set([...(estado.dias || []), ...dias])).filter(k => obj.includes(k) || k === HOY).sort();
  const enArchivo = estado.dias.filter(k => k.slice(0, 7) >= mesMinArchivo()); if (enArchivo.length) estado.archivo = Object.assign({}, estado.archivo || {}, { desde: enArchivo[0], hasta: enArchivo[enArchivo.length - 1] });
  log('Histórico: añadidos', dias.length, 'días ·', estado.dias.length, 'de', obj.length, 'en la copia');
}
// Añade días a archivo-CC-AAAA-MM (sustituye los que ya estuvieran). Solo en la carpeta de GitHub, no en Firebase.
async function guardarArchivo(cc, m, filasPorDia, fuente) {
  const nombre = 'archivo-' + cc + '-' + m, a = descodificarN(await leer(nombre), FA.length);
  const antes = {}; filasPorDia.forEach(([k]) => { const ks = Object.keys(a).filter(x => x <= k).sort(); antes[k] = ks.length ? a[ks[ks.length - 1]] : null; });
  filasPorDia.forEach(([k, fila]) => { a[k] = fila; });
  const doc = Object.assign({ v: 1, cc, f: FA, t: Date.now(), fuente }, codificarN(a, FA.length));
  if (DIR) fs.writeFileSync(path.join(DIR, nombre + '.json'), JSON.stringify(doc)); else await escribir(nombre, doc);
  return antes;
}
// ---------- 2c. cambios a lo largo del día (desde el 07/12/2026) ----------
// En cada ejecución (cada ~30 min) se apunta qué gasolineras han cambiado de precio desde la ejecución anterior y a qué hora,
// en intradia-CC-AAAA-MM.json: { v, cc, d: { 'AAAA-MM-DD HHMM': 'id.carburante.precio,…' } } (id y precio en milésimas, en
// base 36; carburantes 0–3 = gasolina 95, diésel, gasolina 98 y diésel premium). Sirve para saber a qué hora suele cambiar
// cada gasolinera y para afinar la previsión del mejor día. Solo en la carpeta de GitHub.
async function anotarCambios(cc, dia, hhmm, antes, ahora) {
  if (!DIR || !antes) return 0;
  const toks = [];
  Object.keys(ahora).forEach(id => { const a = antes[id], b = ahora[id]; if (!a) return; for (let j = 0; j < 4; j++) if (b[j] && a[j] && b[j] !== a[j]) toks.push((+id).toString(36) + '.' + j + '.' + b[j].toString(36)); });
  if (!toks.length) return 0;
  const nombre = 'intradia-' + cc + '-' + dia.slice(0, 7); let doc = null;
  try { doc = JSON.parse(fs.readFileSync(path.join(DIR, nombre + '.json'), 'utf8')); } catch (e) { doc = { v: 1, cc, d: {} }; }
  const k = dia + ' ' + hhmm; doc.d[k] = doc.d[k] ? doc.d[k] + ',' + toks.join(',') : toks.join(','); doc.t = Date.now();
  fs.writeFileSync(path.join(DIR, nombre + '.json'), JSON.stringify(doc));
  return toks.length;
}
// Limpieza diaria: borra los meses del archivo que ya no hacen falta (más antiguos que DIAS_ARCHIVO días)
function limpiarArchivo() {
  if (!DIR) return; const minM = mesMinArchivo(); let n = 0;
  fs.readdirSync(DIR).forEach(f => { const m = /^(?:archivo|intradia)-\d{2}-(\d{4}-\d{2})\.json$/.exec(f); if (m && m[1] < minM) { fs.unlinkSync(path.join(DIR, f)); n++; } });
  if (n) log('Limpieza: borrados', n, 'ficheros del archivo anteriores a', minM);
}

// ---------- 2b. histórico PROPIO (desde el 04/12/2026) ----------
// Desde que el histórico del Ministerio dejó de responder, GasolCitys anota él mismo los precios de cada día con lo que
// lee en cada ejecución (Ministerio o Geoportal). Se guarda el último precio visto de cada día:
//   · espejoh-CC: el histórico que usa la app para la previsión (4 carburantes; 63 días + 4 muestras al mes).
//   · archivo-CC-AAAA-MM: archivo con todos los carburantes de los últimos 400 días (DIAS_ARCHIVO), un fichero por provincia
//     y mes; los meses más antiguos se borran solos. También se rellena con el histórico del Ministerio cuando responde.
//     Formato: { v, cc, f: [carburantes], ids: [códigos], d: { día: cambios } }, celdas = gasolinera × carburantes en
//     milésimas, cada día solo lo que cambia (como espejoh, pero con f.length carburantes en vez de 4).
const FA = ['gasolina 95 e5', 'gasoleo a', 'gasolina 98 e5', 'gasoleo premium', 'gasolina 95 e10', 'gasolina 95 e5 premium', 'gasolina 98 e10', 'gasolina renovable', 'diesel renovable', 'gasoleo b', 'gases licuados del petroleo', 'gas natural comprimido', 'gas natural licuado', 'biogas natural comprimido', 'biogas natural licuado', 'hidrogeno', 'biodiesel', 'bioetanol', 'gasolina 95 e85', 'adblue'];
function codificarN(dias, K) {
  const keys = Object.keys(dias).sort(), ids = Array.from(new Set(keys.flatMap(k => Object.keys(dias[k]).map(Number)))).sort((a, b) => a - b);
  const prev = new Array(ids.length * K).fill(0), d = {};
  keys.forEach(k => { const row = dias[k], out = []; let gap = 0;
    ids.forEach((id, i) => { const v = row[id] || []; for (let j = 0; j < K; j++) { const x = v[j] || 0, c = i * K + j, dl = x - prev[c]; if (dl) { out.push((gap ? gap.toString(36) + ':' : '') + dl.toString(36)); gap = 0; prev[c] = x; } else gap++; } });
    d[k] = out.join(','); });
  return { ids, d };
}
function descodificarN(h, K) {
  const out = {}; if (!h || !h.ids || !h.d) return out;
  const cur = new Array(h.ids.length * K).fill(0);
  Object.keys(h.d).sort().forEach(k => {
    let pos = 0; if (h.d[k]) h.d[k].split(',').forEach(tok => { const c = tok.indexOf(':'); if (c >= 0) { pos += parseInt(tok.slice(0, c), 36); tok = tok.slice(c + 1); } cur[pos] += parseInt(tok, 36); pos++; });
    const row = {}; h.ids.forEach((id, i) => { const v = cur.slice(i * K, i * K + K); if (v.some(Boolean)) row[id] = v; }); out[k] = row;
  });
  return out;
}
const diaDe = f => /^\d{2}\/\d{2}\/\d{4}/.test(f || '') ? f.slice(6, 10) + '-' + f.slice(3, 5) + '-' + f.slice(0, 2) : HOY;
async function anotarHoy(hoy, estado) {
  const dia = diaDe(hoy.fecha), need = new Set(diasNecesarios().concat([dia])), hhmm = /\d{2}:\d{2}/.test(hoy.fecha || '') ? hoy.fecha.slice(11, 13) + hoy.fecha.slice(14, 16) : new Date().toISOString().slice(11, 16).replace(':', ''); let n = 0, nc = 0;
  await enParalelo(Object.keys(hoy.porProv).sort(), 6, async cc => {
    const filas = hoy.porProv[cc];
    // Histórico de la previsión (4 carburantes, en euros como el del Ministerio)
    const h = descodificar(await leer('espejoh-' + cc)), fila = {};
    filas.forEach(r => { const v = PF.map(f => r.p[f] ? r.p[f] / 1000 : null); if (v.some(Boolean)) fila[r.id] = v; });
    h[dia] = fila; Object.keys(h).forEach(k => { if (!need.has(k)) delete h[k]; });
    let doc = Object.assign({ v: 1, cc, t: Date.now() }, codificar(h));
    while (JSON.stringify(doc).length > LIMITE) { const old = Object.keys(h).sort()[0]; delete h[old]; doc = Object.assign({ v: 1, cc, t: Date.now() }, codificar(h)); }
    await escribir('espejoh-' + cc, doc);
    // Archivo permanente del mes (todos los carburantes, en milésimas). Solo en la carpeta de GitHub, no en Firebase.
    const filaA = {}; filas.forEach(r => { const v = FA.map(f => r.p[f] || 0); if (v.some(Boolean)) filaA[r.id] = v; });
    const antes = await guardarArchivo(cc, dia.slice(0, 7), [[dia, filaA]], hoy.fuente);
    try { nc += await anotarCambios(cc, dia, hhmm, antes && antes[dia], filaA); } catch (e) { log('  ' + cc + ': cambios del día con error:', e.message.slice(0, 80)); }
    n += Object.keys(fila).length;
  });
  const obj = new Set(diasObjetivo()); estado.dias = Array.from(new Set([...(estado.dias || []).filter(k => obj.has(k)), dia])).sort();
  estado.archivo = Object.assign({ desde: dia }, estado.archivo || {}, { hasta: dia });
  log('Histórico propio: anotado el', dia, '·', n, 'gasolineras · archivo desde el', estado.archivo.desde, '·', nc, 'cambios de precio desde la ejecución anterior');
}

// ---------- programa principal ----------
(async () => {
  // Sin carpeta ni secreto no hay dónde publicar: se avisa en el registro, pero sin marcar error (no llegan correos cada hora).
  if (env.FIREBASE_SERVICE_ACCOUNT) SA = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
  if (!DIR && !SA) { aviso('Sin ESPEJO_DIR ni secreto FIREBASE_SERVICE_ACCOUNT: la copia de respaldo no se publica.'); return; }
  log('GasolCitys · copia de respaldo de precios ·', HOY, [DIR && 'carpeta ' + DIR, SA && 'Firebase'].filter(Boolean).join(' + '));
  const estado = (await leer('espejo-estado')) || {};
  // Cadena de fuentes: se usa la primera que dé una lista completa (una lista vacía o a medias cuenta como fallo).
  const cuenta = h => h ? Object.values(h.porProv).reduce((a, l) => a + l.length, 0) : 0;
  const completa = h => cuenta(h) >= Math.max(5000, cuenta({ porProv: Object.fromEntries(Object.entries(estado.prov || {}).map(([k, n]) => [k, { length: n }])) }) * 0.8) && Object.keys(h.porProv).length >= 45;
  const edad = () => estado.ts ? Date.now() - estado.ts : Infinity;
  const FUENTES = [
    ['Ministerio (REST)', () => desdeRest()],
    ['Geoportal (listado)', () => desdeGeoportal(estado)],
    ['Geoportal (buscador, servidor del Ministerio)', () => desdeBuscador(URLS.geoportal2), EDAD_BUSCADOR],
    ['Geoportal (buscador)', () => desdeBuscador(URLS.geoportal), EDAD_BUSCADOR]
  ];
  // Si ninguna fuente está completa, se aprovechan las provincias que sí han llegado enteras (las demás siguen con su última lista)
  const enteras = h => Object.entries(h && h.porProv || {}).filter(([cc, l]) => estado.prov && estado.prov[cc] && l.length >= estado.prov[cc] * 0.8);
  let hoy = null, parte = null; const fuentes = {}, saltar = (env.SALTAR_FUENTES || '').split(',').filter(Boolean); // SALTAR_FUENTES=0,1 (pruebas)
  for (const [i, [nombre, fn, min]] of FUENTES.entries()) {
    if (hoy || saltar.includes(String(i))) continue;
    if (min && edad() < min) { fuentes[nombre] = 'no ha hecho falta (copia de hace ' + Math.round(edad() / 60e3) + ' min)'; log(nombre + ':', fuentes[nombre]); continue; }
    try {
      const h = await fn();
      if (!completa(h)) { const E = enteras(h); if (E.length) parte = Object.assign({}, h, { porProv: Object.assign(Object.fromEntries(E), parte ? parte.porProv : {}) }); throw new Error('lista incompleta: ' + cuenta(h) + ' gasolineras, ' + E.length + ' provincias enteras'); }
      hoy = h; fuentes[nombre] = 'bien'; log(nombre + ':', cuenta(h), 'gasolineras ·', h.fecha);
    } catch (e) { fuentes[nombre] = String(e.message || e).slice(0, 140); log(nombre, 'no sirve:', fuentes[nombre]); }
  }
  const aMedias = !hoy && parte; if (aMedias) hoy = parte;
  estado.parcial = aMedias ? { n: Object.keys(parte.porProv).length, fecha: parte.fecha } : null;
  estado.fuentes = fuentes; // qué ha pasado con cada fuente en esta ejecución (lo lee la vigilancia)
  const total = cuenta(hoy);
  if (!hoy) {
    aviso('Sin precios nuevos: se mantiene la copia del ' + (estado.fecha || '—') + '.');
  } else {
    const prevN = estado.prov || {}, nuevoN = Object.assign({}, prevN); let n = 0, kb = 0;
    await enParalelo(Object.keys(hoy.porProv).sort(), 6, async cc => {
      const filas = hoy.porProv[cc];
      if (prevN[cc] && filas.length < prevN[cc] * 0.5) { log('  ' + cc + ': solo', filas.length, 'de', prevN[cc], 'gasolineras: se mantiene la copia anterior'); return; }
      const bytes = await escribir('espejo-' + cc, docProvincia(cc, filas, hoy.fecha, hoy.fuente, hoy.t)); kb += bytes / 1024; nuevoN[cc] = filas.length; n++;
    });
    // Con una lista a medias no se toca la hora general: así la próxima pasada lo vuelve a intentar y la vigilancia avisa si dura
    if (aMedias) { estado.prov = nuevoN; aviso('Lista a medias: se renuevan ' + n + ' provincias y las demás siguen con su última lista.'); }
    else Object.assign(estado, { v: 1, fecha: hoy.fecha, ts: epochMadrid(hoy.fecha), t: hoy.t, fuente: hoy.fuente, prov: nuevoN });
    log('Publicadas', n, 'provincias ·', total, 'gasolineras ·', Math.round(kb), 'KB · fuente:', hoy.fuente);
    try { await anotarHoy(hoy, estado); } catch (e) { aviso('Histórico propio con error: ' + e.message.slice(0, 160)); }
  }
  try { if (MAX_HIST > 0) await historico(estado); } catch (e) { log('Histórico con error:', e.message.slice(0, 160)); }
  try { limpiarArchivo(); } catch (e) { log('Limpieza con error:', e.message.slice(0, 120)); }
  estado.revisado = new Date().toISOString();
  await escribir('espejo-estado', estado);
  log('Hecho.');
})().catch(e => { console.error('ERROR:', e); process.exit(1); });

