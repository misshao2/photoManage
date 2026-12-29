export type EmbedExif = {
  takenAt?: string | null;
  lat?: number | null;
  lon?: number | null;
  cameraMake?: string | null;
  orientation?: number;
};

function toExifDate(raw: string): string | null {
  const match = raw.trim().match(/^(\d{4})[-:](\d{2})[-:](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!match) return null;
  return `${match[1]}:${match[2]}:${match[3]} ${match[4]}:${match[5]}:${match[6]}`;
}

function asciiField(text: string, length: number): Uint8Array {
  const out = new Uint8Array(length);
  const n = Math.min(text.length, length - 1);
  for (let i = 0; i < n; i += 1) out[i] = text.charCodeAt(i) & 0x7f;
  return out;
}

function decimalToDms(dec: number): { ref: string; nums: number[]; dens: number[] } {
  const ref = dec >= 0 ? "N" : "S";
  const abs = Math.abs(dec);
  const deg = Math.floor(abs);
  const minFloat = (abs - deg) * 60;
  const min = Math.floor(minFloat);
  const sec = Math.round((minFloat - min) * 60 * 10000);
  return { ref, nums: [deg, min, sec], dens: [1, 1, 10000] };
}

function concat(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

function copyJpegWithoutExif(src: Uint8Array): Uint8Array {
  const chunks: Uint8Array[] = [src.subarray(0, 2)];
  let i = 2;
  while (i + 1 < src.length) {
    if (src[i] !== 0xff) {
      chunks.push(src.subarray(i));
      break;
    }
    const marker = src[i + 1];
    if (marker === 0xda) {
      chunks.push(src.subarray(i));
      break;
    }
    if (marker === 0xd8 || marker === 0xd9) {
      chunks.push(src.subarray(i, i + 2));
      i += 2;
      continue;
    }
    if (i + 3 >= src.length) {
      chunks.push(src.subarray(i));
      break;
    }
    const size = (src[i + 2] << 8) | src[i + 3];
    const seglen = 2 + size;
    if (seglen < 2 || i + seglen > src.length) {
      chunks.push(src.subarray(i));
      break;
    }
    const isExif =
      marker === 0xe1 &&
      i + 8 <= src.length &&
      src[i + 4] === 0x45 &&
      src[i + 5] === 0x78 &&
      src[i + 6] === 0x69 &&
      src[i + 7] === 0x66;
    if (!isExif) chunks.push(src.subarray(i, i + seglen));
    i += seglen;
  }
  return concat(chunks);
}

class TiffWriter {
  private readonly view: DataView;
  readonly buf: Uint8Array;
  p = 0;

  constructor(capacity: number) {
    this.buf = new Uint8Array(capacity);
    this.view = new DataView(this.buf.buffer);
  }

  u16(n: number) {
    this.view.setUint16(this.p, n, true);
    this.p += 2;
  }

  u32(n: number) {
    this.view.setUint32(this.p, n >>> 0, true);
    this.p += 4;
  }

  bytes(data: Uint8Array) {
    this.buf.set(data, this.p);
    this.p += data.length;
  }

  pad2() {
    if (this.p % 2) this.u16(0);
  }
}

type IfdEntry = { tag: number; type: number; count: number; inline?: number; data?: Uint8Array };

function writeIfd(w: TiffWriter, entries: IfdEntry[]) {
  let extra = w.p + 2 + entries.length * 12 + 4;
  w.u16(entries.length);
  for (const entry of entries) {
    w.u16(entry.tag);
    w.u16(entry.type);
    w.u32(entry.count);
    const byteLen = entry.data?.length ?? 0;
    if (entry.data && byteLen > 4) {
      w.u32(extra);
      extra += byteLen + (byteLen % 2);
    } else if (entry.data) {
      const packed = new Uint8Array(4);
      packed.set(entry.data);
      w.bytes(packed);
    } else {
      w.u32(entry.inline ?? 0);
    }
  }
  w.u32(0);
  for (const entry of entries) {
    if (entry.data && entry.data.length > 4) {
      w.bytes(entry.data);
      if (entry.data.length % 2) w.buf[w.p++] = 0;
    }
  }
}

function buildTiff(meta: EmbedExif): Uint8Array {
  const date = meta.takenAt ? toExifDate(meta.takenAt) : null;
  const make = (meta.cameraMake || "").trim().slice(0, 31);
  const orientation = meta.orientation && meta.orientation >= 1 && meta.orientation <= 8 ? meta.orientation : 1;
  const hasGps = meta.lat != null && meta.lon != null && Number.isFinite(meta.lat) && Number.isFinite(meta.lon);

  const ifd0: IfdEntry[] = [{ tag: 0x0112, type: 3, count: 1, data: new Uint8Array([orientation, 0, 0, 0]) }];
  if (make) ifd0.push({ tag: 0x010f, type: 2, count: make.length + 1, data: asciiField(make, make.length + 1) });
  if (date) ifd0.push({ tag: 0x0132, type: 2, count: 20, data: asciiField(date, 20) });

  const exifEntries: IfdEntry[] = [];
  if (date) {
    const encoded = asciiField(date, 20);
    exifEntries.push({ tag: 0x9003, type: 2, count: 20, data: encoded });
    exifEntries.push({ tag: 0x9004, type: 2, count: 20, data: encoded });
  }
  const gpsEntries: IfdEntry[] = [];
  if (hasGps) {
    const lat = decimalToDms(meta.lat as number);
    const lonAbs = decimalToDms(Math.abs(meta.lon as number));
    const lonRef = (meta.lon as number) >= 0 ? "E" : "W";
    const packDms = (nums: number[], dens: number[]) => {
      const b = new Uint8Array(24);
      const v = new DataView(b.buffer);
      for (let i = 0; i < 3; i += 1) {
        v.setUint32(i * 8, nums[i], true);
        v.setUint32(i * 8 + 4, dens[i], true);
      }
      return b;
    };
    gpsEntries.push({ tag: 1, type: 2, count: 2, data: asciiField(lat.ref, 2) });
    gpsEntries.push({ tag: 2, type: 5, count: 3, data: packDms(lat.nums, lat.dens) });
    gpsEntries.push({ tag: 3, type: 2, count: 2, data: asciiField(lonRef, 2) });
    gpsEntries.push({ tag: 4, type: 5, count: 3, data: packDms(lonAbs.nums, lonAbs.dens) });
  }

  if (exifEntries.length) ifd0.push({ tag: 0x8769, type: 4, count: 1, inline: 0 });
  if (gpsEntries.length) ifd0.push({ tag: 0x8825, type: 4, count: 1, inline: 0 });

  const w = new TiffWriter(2048);
  w.bytes(new Uint8Array([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]));
  const ifd0Start = w.p;
  writeIfd(w, ifd0);
  const exifStart = w.p;
  if (exifEntries.length) writeIfd(w, exifEntries);
  const gpsStart = w.p;
  if (gpsEntries.length) writeIfd(w, gpsEntries);

  const view = new DataView(w.buf.buffer);
  const count0 = view.getUint16(ifd0Start, true);
  for (let i = 0; i < count0; i += 1) {
    const entry = ifd0Start + 2 + i * 12;
    const tag = view.getUint16(entry, true);
    if (tag === 0x8769) view.setUint32(entry + 8, exifStart, true);
    if (tag === 0x8825) view.setUint32(entry + 8, gpsStart, true);
  }
  return w.buf.subarray(0, w.p);
}

export function embedJpegExif(jpeg: Uint8Array | Buffer, meta: EmbedExif): Uint8Array {
  const src = jpeg instanceof Uint8Array ? jpeg : new Uint8Array(jpeg);
  if (src.length < 4 || src[0] !== 0xff || src[1] !== 0xd8) return src;
  const hasDate = Boolean(meta.takenAt);
  const hasGps = meta.lat != null && meta.lon != null && Number.isFinite(meta.lat) && Number.isFinite(meta.lon);
  if (!hasDate && !hasGps) return src;

  const tiff = buildTiff(meta);
  const app1 = new Uint8Array(4 + 6 + tiff.length);
  app1[0] = 0xff;
  app1[1] = 0xe1;
  const len = 2 + 6 + tiff.length;
  app1[2] = (len >> 8) & 0xff;
  app1[3] = len & 0xff;
  app1[4] = 0x45;
  app1[5] = 0x78;
  app1[6] = 0x69;
  app1[7] = 0x66;
  app1[8] = 0;
  app1[9] = 0;
  app1.set(tiff, 10);

  const stripped = copyJpegWithoutExif(src);
  let insertAt = 2;
  if (stripped.length >= 6 && stripped[2] === 0xff && stripped[3] === 0xe0) {
    const size = (stripped[4] << 8) | stripped[5];
    insertAt = Math.min(stripped.length, 2 + 2 + size);
  }
  const out = new Uint8Array(stripped.length + app1.length);
  out.set(stripped.subarray(0, insertAt), 0);
  out.set(app1, insertAt);
  out.set(stripped.subarray(insertAt), insertAt + app1.length);
  return out;
}
