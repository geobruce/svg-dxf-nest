/* Minimal ZIP writer (STORE, no compression) for the debug package.
 *
 * Zip.make(files) -> Blob('application/zip')
 *   files: [{name, data: string | Uint8Array}]; strings are written as UTF-8.
 * Zip.bytes(files) -> Uint8Array (same archive; used by the Node test). */
(function (root) {
  'use strict';
  const TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(buf) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) c = TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  const utf8 = (s) => new TextEncoder().encode(s);
  // DOS date/time (local time, 2 s resolution, years from 1980)
  function dosStamp(d) {
    const y = Math.max(1980, d.getFullYear());
    return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() };
  }

  // files may hold {name, raw: {method, data, size, crc}}: already compressed (see packed)
  function bytes(files) {
    const stamp = dosStamp(new Date());
    const parts = [], central = [];
    let offset = 0;
    for (const f of files) {
      const name = utf8(f.name), data = f.raw ? f.raw.data : typeof f.data === 'string' ? utf8(f.data) : f.data;
      const crc = f.raw ? f.raw.crc : crc32(data), size = f.raw ? f.raw.size : data.length, method = f.raw ? f.raw.method : 0; // 0 = stored, 8 = deflate
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); // bit 11: UTF-8 names
      lh.setUint16(8, method, true); lh.setUint16(10, stamp.time, true); lh.setUint16(12, stamp.date, true);
      lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, size, true);
      lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
      parts.push(new Uint8Array(lh.buffer), name, data);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
      ch.setUint16(10, method, true); ch.setUint16(12, stamp.time, true); ch.setUint16(14, stamp.date, true);
      ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, size, true);
      ch.setUint16(28, name.length, true); // extra, comment, disk, attributes: 0
      ch.setUint32(42, offset, true);
      central.push(new Uint8Array(ch.buffer), name);
      offset += 30 + name.length + data.length;
    }
    let csize = 0;
    for (const c of central) csize += c.length;
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, csize, true); end.setUint32(16, offset, true);
    const all = parts.concat(central, [new Uint8Array(end.buffer)]);
    const out = new Uint8Array(offset + csize + 22);
    let p = 0;
    for (const a of all) { out.set(a, p); p += a.length; }
    return out;
  }
  const make = (files) => new Blob([bytes(files)], { type: 'application/zip' });

  // Zip.packed(files) -> Promise<Blob>: compressed where the browser can and where it helps
  async function packed(files) {
    if (typeof CompressionStream === 'undefined') return make(files);
    const out = [];
    for (const f of files) {
      const data = typeof f.data === 'string' ? utf8(f.data) : f.data;
      let small = null;
      try { small = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer()); } catch (e) { /* (no deflate-raw: stored) */ }
      out.push(small && small.length < data.length ? { name: f.name, raw: { method: 8, data: small, size: data.length, crc: crc32(data) } } : { name: f.name, data });
    }
    return make(out);
  }

  // Zip.read(bytes) -> Promise<[{name, data: Uint8Array}]>: reads the central directory; STORE (0) and DEFLATE (8,
  // so a package that was re-zipped by the OS still opens). Folder entries are left out.
  async function inflateRaw(comp) {
    if (typeof process !== 'undefined' && process.versions && process.versions.node && typeof require === 'function') {
      const out = require('zlib').inflateRawSync(Buffer.from(comp.buffer, comp.byteOffset, comp.length));
      return new Uint8Array(out.buffer, out.byteOffset, out.length);
    }
    if (typeof DecompressionStream === 'undefined') throw new Error('this browser cannot unpack compressed zip files');
    const stream = new Blob([comp]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  async function read(input) {
    const u8 = input instanceof Uint8Array ? input : new Uint8Array(input.buffer || input, input.byteOffset || 0, input.byteLength);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 22 - 65535); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('not a zip file');
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const out = [], dec = new TextDecoder('utf-8');
    for (let n = 0; n < count; n++) {
      if (p + 46 > u8.length || dv.getUint32(p, true) !== 0x02014b50) throw new Error('damaged zip directory');
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
      const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lho = dv.getUint32(p + 42, true);
      const name = dec.decode(u8.subarray(p + 46, p + 46 + nl));
      p += 46 + nl + el + cl;
      if (name.endsWith('/')) continue;
      if (lho + 30 > u8.length || dv.getUint32(lho, true) !== 0x04034b50) throw new Error('damaged zip entry ' + name);
      const start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
      const comp = u8.subarray(start, start + csize);
      let data;
      if (method === 0) data = comp.slice();
      else if (method === 8) data = await inflateRaw(comp);
      else throw new Error('unsupported zip method ' + method + ' in ' + name);
      if (data.length !== usize && method === 0) throw new Error('damaged zip entry ' + name);
      out.push({ name, data });
    }
    return out;
  }

  const Zip = { make, bytes, packed, read, crc32 };
  if (typeof module !== 'undefined' && module.exports) module.exports = Zip;
  else root.Zip = Zip;
})(typeof self !== 'undefined' ? self : this);
