export type ExifMeta = {
  takenAt: string | null;
  timeSource: string;
  lat: number | null;
  lon: number | null;
  cameraMake: string | null;
  orientation: number;
};

const EMPTY: ExifMeta = {
  takenAt: null,
  timeSource: "未知",
  lat: null,
  lon: null,
  cameraMake: null,
  orientation: 1,
};

function formatExifDate(raw: string): string | null {
  const match = raw.trim().match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!match) return null;
  return `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}:${match[6]}`;
}

function readAscii(view: DataView, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    const code = view.getUint8(offset + i);
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out.trim();
}

function rationalsToFloat(view: DataView, offset: number, count: number, little: boolean): number[] {
  const values: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const num = view.getUint32(offset + i * 8, little);
    const den = view.getUint32(offset + i * 8 + 4, little) || 1;
    values.push(num / den);
  }
  return values;
}

function dmsToDecimal(values: number[], ref: string): number | null {
  if (values.length < 3) return null;
  const sign = ref === "S" || ref === "W" ? -1 : 1;
  return sign * (values[0] + values[1] / 60 + values[2] / 3600);
}

export function parseJpegExif(buffer: ArrayBuffer): ExifMeta {
  const view = new DataView(buffer);
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return { ...EMPTY };
  let offset = 2;
  while (offset + 4 < view.byteLength) {
    if (view.getUint8(offset) !== 0xff) break;
    const marker = view.getUint8(offset + 1);
    const size = view.getUint16(offset + 2);
    if (marker === 0xe1 && size > 8) {
      const start = offset + 4;
      if (readAscii(view, start, 4) === "Exif") {
        return parseTiff(buffer, start + 6);
      }
    }
    if (size < 2) break;
    offset += 2 + size;
  }
  return { ...EMPTY };
}

function parseTiff(buffer: ArrayBuffer, tiffStart: number): ExifMeta {
  const view = new DataView(buffer);
  if (tiffStart + 8 > view.byteLength) return { ...EMPTY };
  const endian = String.fromCharCode(view.getUint8(tiffStart), view.getUint8(tiffStart + 1));
  const little = endian === "II";
  if (endian !== "II" && endian !== "MM") return { ...EMPTY };

  const result: ExifMeta = { ...EMPTY };
  let latRef = "";
  let lonRef = "";
  let latValues: number[] = [];
  let lonValues: number[] = [];
  const visited = new Set<number>();

  const readIfd = (ifdOffset: number, kind: "ifd0" | "exif" | "gps") => {
    const abs = tiffStart + ifdOffset;
    if (abs + 2 > view.byteLength || visited.has(abs)) return;
    visited.add(abs);
    const count = view.getUint16(abs, little);
    for (let i = 0; i < count; i += 1) {
      const entry = abs + 2 + i * 12;
      if (entry + 12 > view.byteLength) return;
      const tag = view.getUint16(entry, little);
      const type = view.getUint16(entry + 2, little);
      const num = view.getUint32(entry + 4, little);
      const valueOff = entry + 8;
      const typeSize = type === 3 ? 2 : type === 4 || type === 9 ? 4 : type === 5 || type === 10 ? 8 : 1;
      const byteLen = num * typeSize;
      const dataOffset = byteLen > 4 ? tiffStart + view.getUint32(valueOff, little) : valueOff;
      if (dataOffset < 0 || dataOffset + Math.min(byteLen, 256) > view.byteLength) continue;

      if (kind === "ifd0" && tag === 0x010f && type === 2) {
        result.cameraMake = readAscii(view, dataOffset, num);
      } else if (kind === "ifd0" && tag === 0x0112 && type === 3) {
        result.orientation = view.getUint16(dataOffset, little) || 1;
      } else if (kind === "ifd0" && tag === 0x8769 && type === 4) {
        readIfd(view.getUint32(valueOff, little), "exif");
      } else if (kind === "ifd0" && tag === 0x8825 && type === 4) {
        readIfd(view.getUint32(valueOff, little), "gps");
      } else if (kind === "exif" && (tag === 0x9003 || tag === 0x9004 || tag === 0x0132) && type === 2) {
        const formatted = formatExifDate(readAscii(view, dataOffset, num));
        if (formatted && (!result.takenAt || tag === 0x9003)) {
          result.takenAt = formatted;
          result.timeSource = "EXIF";
        }
      } else if (kind === "gps" && tag === 1 && type === 2) {
        latRef = readAscii(view, dataOffset, num);
      } else if (kind === "gps" && tag === 2 && type === 5) {
        latValues = rationalsToFloat(view, dataOffset, Math.min(num, 3), little);
      } else if (kind === "gps" && tag === 3 && type === 2) {
        lonRef = readAscii(view, dataOffset, num);
      } else if (kind === "gps" && tag === 4 && type === 5) {
        lonValues = rationalsToFloat(view, dataOffset, Math.min(num, 3), little);
      }
    }
  };

  readIfd(view.getUint32(tiffStart + 4, little), "ifd0");
  if (latValues.length && latRef) result.lat = dmsToDecimal(latValues, latRef);
  if (lonValues.length && lonRef) result.lon = dmsToDecimal(lonValues, lonRef);
  return result;
}
