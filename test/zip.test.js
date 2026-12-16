'use strict';
const assert = require('assert');
const Zip = require('../js/zip.js');

// minimal reader: find the end record, walk the central directory, check CRC and content of each entry
function read(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.length);
  let e = buf.length - 22;
  while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  assert(e >= 0, 'end record');
  const n = dv.getUint16(e + 10, true);
  let p = dv.getUint32(e + 16, true);
  const out = {};
  for (let i = 0; i < n; i++) {
    assert.strictEqual(dv.getUint32(p, true), 0x02014b50, 'central header');
    assert.ok(dv.getUint16(p + 8, true) & 0x800, 'UTF-8 flag');
    assert.strictEqual(dv.getUint16(p + 10, true), 0, 'stored');
    const crc = dv.getUint32(p + 16, true), size = dv.getUint32(p + 24, true), nl = dv.getUint16(p + 28, true);
    const lo = dv.getUint32(p + 42, true);
    const name = Buffer.from(buf.subarray(p + 46, p + 46 + nl)).toString('utf8');
    assert.strictEqual(dv.getUint32(lo, true), 0x04034b50, 'local header');
    const ln = dv.getUint16(lo + 26, true), le = dv.getUint16(lo + 28, true);
    const data = buf.subarray(lo + 30 + ln + le, lo + 30 + ln + le + size);
    assert.strictEqual(Zip.crc32(data), crc, 'crc of ' + name);
    out[name] = Buffer.from(data);
    p += 46 + nl;
  }
  return out;
}

assert.strictEqual(Zip.crc32(Buffer.from('123456789')), 0xCBF43926); // the standard CRC-32 check value
const bin = new Uint8Array(1000).map((_, i) => (i * 7) & 255);
const z = read(Zip.bytes([{ name: 'a/één.txt', data: 'héllo wörld' }, { name: 'b.bin', data: bin }]));
assert.deepStrictEqual(Object.keys(z), ['a/één.txt', 'b.bin']);
assert.strictEqual(z['a/één.txt'].toString('utf8'), 'héllo wörld');
assert.ok(Buffer.compare(z['b.bin'], Buffer.from(bin)) === 0);
assert.strictEqual(Zip.make([{ name: 'x', data: '' }]).type, 'application/zip');
// Zip.read: round trip with Zip.make (STORE), and a DEFLATE zip built by hand with Node zlib
(async () => {
  const zlib = require('zlib');
  const files = [{ name: 'a/één.txt', data: 'héllo wörld' }, { name: 'b.bin', data: bin }];
  const back = await Zip.read(Zip.bytes(files));
  assert.deepStrictEqual(back.map((f) => f.name), ['a/één.txt', 'b.bin']);
  assert.strictEqual(Buffer.from(back[0].data).toString('utf8'), 'héllo wörld');
  assert.ok(Buffer.compare(Buffer.from(back[1].data), Buffer.from(bin)) === 0);
  // deflate zip: local header + data, central directory, end record (with an extra field and a folder entry)
  const entries = [{ name: 'dir/', raw: Buffer.alloc(0), method: 0 }, { name: 'sources/x.svg', raw: Buffer.from('<svg>'.repeat(500)), method: 8 }, { name: 'n.txt', raw: Buffer.from('plain'), method: 0 }];
  const chunks = [], central = [];
  let off = 0;
  for (const e of entries) {
    const nm = Buffer.from(e.name), data = e.method === 8 ? zlib.deflateRawSync(e.raw) : e.raw, extra = Buffer.alloc(4);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(e.method, 8); lh.writeUInt32LE(Zip.crc32(e.raw), 14);
    lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(e.raw.length, 22); lh.writeUInt16LE(nm.length, 26); lh.writeUInt16LE(extra.length, 28);
    chunks.push(lh, nm, extra, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(e.method, 10); ch.writeUInt32LE(Zip.crc32(e.raw), 16);
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(e.raw.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42);
    central.push(ch, nm);
    off += 30 + nm.length + extra.length + data.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  const got = await Zip.read(new Uint8Array(Buffer.concat(chunks.concat([cd, end]))));
  assert.deepStrictEqual(got.map((f) => f.name), ['sources/x.svg', 'n.txt']);
  assert.strictEqual(Buffer.from(got[0].data).toString(), '<svg>'.repeat(500));
  assert.strictEqual(Buffer.from(got[1].data).toString(), 'plain');
  await assert.rejects(Zip.read(new Uint8Array(10)), /not a zip/);
  console.log('zip ok');
})().catch((e) => { console.error(e); process.exit(1); });
