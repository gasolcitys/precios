// GasolCitys — lector mínimo de hojas Excel antiguas (.xls, BIFF8), sin dependencias.
// Solo lo necesario para el listado de precios del Geoportal del Ministerio (preciosEESS_es.xls):
// textos (tabla compartida SST), números (NUMBER, RK, MULRK) y la primera hoja.
// © 2026 Beatriz Gil Moreno y Carlos Nieto Navas. Todos los derechos reservados.

// ---------- contenedor OLE (Compound File Binary) ----------
function cfbStream(buf, wanted) {
  if (buf.readUInt32LE(0) !== 0xE011CFD0 || buf.readUInt32LE(4) !== 0xE11AB1A1) throw new Error('no es un fichero .xls');
  const ss = 1 << buf.readUInt16LE(0x1E), mss = 1 << buf.readUInt16LE(0x20);
  const nFat = buf.readUInt32LE(0x2C), dir0 = buf.readUInt32LE(0x30), cutoff = buf.readUInt32LE(0x38);
  const mfat0 = buf.readUInt32LE(0x3C), difat0 = buf.readUInt32LE(0x44);
  const off = s => (s + 1) * ss;
  // Sectores de la tabla FAT: 109 en la cabecera + cadena DIFAT
  const fatSecs = [];
  for (let i = 0; i < 109 && fatSecs.length < nFat; i++) fatSecs.push(buf.readUInt32LE(0x4C + i * 4));
  for (let s = difat0, guard = 0; s < 0xFFFFFFFA && fatSecs.length < nFat && guard < 1e5; guard++) {
    const per = ss / 4 - 1;
    for (let i = 0; i < per && fatSecs.length < nFat; i++) fatSecs.push(buf.readUInt32LE(off(s) + i * 4));
    s = buf.readUInt32LE(off(s) + per * 4);
  }
  const fat = [];
  fatSecs.forEach(s => { for (let i = 0; i < ss / 4; i++) fat.push(buf.readUInt32LE(off(s) + i * 4)); });
  const chain = s0 => { const out = []; for (let s = s0, g = 0; s < 0xFFFFFFFA && g < fat.length; g++) { out.push(s); s = fat[s]; } return out; };
  const read = (s0, size) => { const parts = chain(s0).map(s => buf.subarray(off(s), off(s) + ss)); return Buffer.concat(parts).subarray(0, size); };
  const dir = read(dir0, chain(dir0).length * ss);
  const entries = [];
  for (let p = 0; p + 128 <= dir.length; p += 128) {
    const nl = dir.readUInt16LE(p + 0x40); if (!nl) continue;
    entries.push({ name: dir.toString('utf16le', p, p + nl - 2), type: dir[p + 0x42], start: dir.readUInt32LE(p + 0x74), size: dir.readUInt32LE(p + 0x78) });
  }
  const e = entries.find(x => x.type === 2 && wanted.includes(x.name));
  if (!e) throw new Error('el .xls no tiene hoja de cálculo');
  if (e.size >= cutoff) return read(e.start, e.size);
  // Flujo pequeño: va dentro del «mini stream» de la entrada raíz
  const root = entries.find(x => x.type === 5), mini = read(root.start, root.size), mfat = [];
  chain(mfat0).forEach(s => { for (let i = 0; i < ss / 4; i++) mfat.push(buf.readUInt32LE(off(s) + i * 4)); });
  const parts = []; for (let s = e.start, g = 0; s < 0xFFFFFFFA && g < mfat.length; g++) { parts.push(mini.subarray(s * mss, (s + 1) * mss)); s = mfat[s]; }
  return Buffer.concat(parts).subarray(0, e.size);
}

// ---------- registros BIFF8 ----------
const rk = v => { let n = (v & 2) ? (v >> 2) : (() => { const b = Buffer.alloc(8); b.writeInt32LE(v & 0xFFFFFFFC, 4); return b.readDoubleLE(0); })(); return (v & 1) ? n / 100 : n; };

// Tabla de textos compartidos (SST): los textos pueden partirse entre registros CONTINUE.
function parseSST(segs) {
  let si = 0, seg = segs[0], p = 8; const out = [], total = seg.readUInt32LE(4);
  const need = () => { if (p >= seg.length) { si++; seg = segs[si]; p = 0; } };
  const skip = n => { while (n > 0) { need(); const k = Math.min(n, seg.length - p); p += k; n -= k; } };
  while (out.length < total && seg) {
    need(); const cch = seg.readUInt16LE(p); p += 2;
    need(); let flags = seg[p++];
    let runs = 0, ext = 0;
    if (flags & 8) { need(); runs = seg.readUInt16LE(p); p += 2; }
    if (flags & 4) { need(); ext = seg.readUInt32LE(p); p += 4; }
    let s = '', left = cch;
    while (left > 0) {
      if (p >= seg.length) { si++; seg = segs[si]; p = 0; flags = seg[p++]; } // al cambiar de registro se repite el byte de formato
      const wide = flags & 1, avail = Math.floor((seg.length - p) / (wide ? 2 : 1)), n = Math.min(left, avail);
      s += wide ? seg.toString('utf16le', p, p + n * 2) : seg.toString('latin1', p, p + n);
      p += n * (wide ? 2 : 1); left -= n;
    }
    skip(runs * 4 + ext);
    out.push(s);
  }
  return out;
}

// Devuelve las filas de la primera hoja como matriz de valores (texto o número).
export function leerXls(buf) {
  const wb = cfbStream(buf, ['Workbook', 'Book']);
  let sst = [], sheets = [], p = 0, sheetIdx = -1, sstSegs = null;
  const rows = [];
  const put = (r, c, v) => { if (sheetIdx !== 0) return; (rows[r] || (rows[r] = []))[c] = v; };
  while (p + 4 <= wb.length) {
    const t = wb.readUInt16LE(p), len = wb.readUInt16LE(p + 2), d = wb.subarray(p + 4, p + 4 + len); p += 4 + len;
    if (sstSegs && t !== 0x003C) { sst = parseSST(sstSegs); sstSegs = null; }
    switch (t) {
      case 0x0809: if (d.readUInt16LE(2) === 0x0010) sheetIdx++; break; // BOF de una hoja
      case 0x0085: sheets.push(d.readUInt32LE(0)); break;
      case 0x00FC: sstSegs = [d]; break;
      case 0x003C: if (sstSegs) sstSegs.push(d); break;
      case 0x00FD: put(d.readUInt16LE(0), d.readUInt16LE(2), sst[d.readUInt32LE(6)]); break;
      case 0x0203: put(d.readUInt16LE(0), d.readUInt16LE(2), d.readDoubleLE(6)); break;
      case 0x027E: put(d.readUInt16LE(0), d.readUInt16LE(2), rk(d.readInt32LE(6))); break;
      case 0x00BD: { const r = d.readUInt16LE(0), c0 = d.readUInt16LE(2), n = (len - 6) / 6; for (let i = 0; i < n; i++) put(r, c0 + i, rk(d.readInt32LE(4 + i * 6 + 2))); break; }
      case 0x0204: { const r = d.readUInt16LE(0), c = d.readUInt16LE(2), cch = d.readUInt16LE(6), wide = d[8] & 1; put(r, c, wide ? d.toString('utf16le', 9, 9 + cch * 2) : d.toString('latin1', 9, 9 + cch)); break; }
      case 0x0006: { if (d.readUInt16LE(12) !== 0xFFFF) put(d.readUInt16LE(0), d.readUInt16LE(2), d.readDoubleLE(6)); break; } // fórmula con resultado numérico
    }
    if (sheetIdx > 0) break; // solo la primera hoja
  }
  return rows;
}
