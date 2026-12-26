/** Growable big-endian / little-endian byte writer shared by the PSD and ZIP encoders. */
export class ByteWriter {
  private buf: Uint8Array;
  private view: DataView;
  length = 0;

  constructor(initialCapacity = 1 << 16) {
    const capacity = Number.isFinite(initialCapacity) ? Math.max(1, Math.floor(initialCapacity)) : 1 << 16;
    this.buf = new Uint8Array(capacity);
    this.view = new DataView(this.buf.buffer);
  }

  private ensure(extra: number): void {
    const need = this.length + extra;
    if (need <= this.buf.length) return;
    let cap = Math.max(1, this.buf.length * 2);
    while (cap < need) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }

  u8(v: number): void {
    this.ensure(1);
    this.buf[this.length++] = v & 0xff;
  }

  u16(v: number, littleEndian = false): void {
    this.ensure(2);
    this.view.setUint16(this.length, v, littleEndian);
    this.length += 2;
  }

  i16(v: number): void {
    this.ensure(2);
    this.view.setInt16(this.length, v);
    this.length += 2;
  }

  u32(v: number, littleEndian = false): void {
    this.ensure(4);
    this.view.setUint32(this.length, v >>> 0, littleEndian);
    this.length += 4;
  }

  i32(v: number): void {
    this.ensure(4);
    this.view.setInt32(this.length, v);
    this.length += 4;
  }

  bytes(src: Uint8Array): void {
    this.ensure(src.length);
    this.buf.set(src, this.length);
    this.length += src.length;
  }

  ascii(s: string): void {
    this.ensure(s.length);
    for (let i = 0; i < s.length; i++) this.buf[this.length++] = s.charCodeAt(i) & 0xff;
  }

  zeros(n: number): void {
    if (!Number.isInteger(n) || n < 0) {
      throw new RangeError(`ByteWriter.zeros requires a non-negative integer, got ${n}`);
    }
    this.ensure(n);
    this.buf.fill(0, this.length, this.length + n);
    this.length += n;
  }

  /** Overwrite a big-endian u32 written earlier (section lengths known only afterwards). */
  patchU32(offset: number, v: number): void {
    this.view.setUint32(offset, v >>> 0);
  }

  /** Overwrite a big-endian u16 written earlier. */
  patchU16(offset: number, v: number): void {
    this.view.setUint16(offset, v);
  }

  finish(): Uint8Array {
    return this.buf.slice(0, this.length);
  }
}

/**
 * Slicing-by-8 tables, 256 entries each. The first is the classic byte-at-a-time table; table `t`
 * advances a byte through `t` further zero bytes, so eight input bytes fold into the CRC at once.
 */
const CRC_TABLES = (() => {
  const table = new Uint32Array(256 * 8);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  for (let i = 256; i < table.length; i++) {
    const prev = table[i - 256];
    table[i] = table[prev & 0xff] ^ (prev >>> 8);
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  const t = CRC_TABLES;
  const length = data.length;
  const blockEnd = length - (length % 8);
  let c = 0xffffffff;
  let i = 0;
  for (; i < blockEnd; i += 8) {
    c ^= data[i] | (data[i + 1] << 8) | (data[i + 2] << 16) | (data[i + 3] << 24);
    c =
      t[1792 + (c & 0xff)] ^
      t[1536 + ((c >>> 8) & 0xff)] ^
      t[1280 + ((c >>> 16) & 0xff)] ^
      t[1024 + (c >>> 24)] ^
      t[768 + data[i + 4]] ^
      t[512 + data[i + 5]] ^
      t[256 + data[i + 6]] ^
      t[data[i + 7]];
  }
  for (; i < length; i++) c = t[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
