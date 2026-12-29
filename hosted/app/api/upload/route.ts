import { parseJpegExif } from "../../../lib/exif";
import { json, jsonError } from "../../../lib/http";
import { MAX_BATCH_UPLOAD, MAX_UPLOAD_BYTES } from "../../../lib/limits";
import { insertPhoto } from "../../../lib/photos";
import { ownerKey, requireOwner } from "../../../lib/owner";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  const identity = await requireOwner(request);
  if (identity instanceof Response) return identity;
  const owner = ownerKey(identity);
  try {
    const form = await request.formData();
    const photo = form.get("photo");
    const thumb = form.get("thumb");
    if (!(photo instanceof Blob) || !(thumb instanceof Blob)) {
      return jsonError("缺少照片或缩略图");
    }
    if (photo.size > MAX_UPLOAD_BYTES) {
      return jsonError(`单张照片需小于 ${(MAX_UPLOAD_BYTES / 1024 / 1024).toFixed(1)} MB（请先在手机上压缩或由页面自动缩小）`);
    }
    const bytes = Buffer.from(await photo.arrayBuffer());
    const thumbBytes = Buffer.from(await thumb.arrayBuffer());
    if (bytes.length < 32 || thumbBytes.length < 32) {
      return jsonError("文件过小，不像有效图片");
    }
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) {
      return jsonError("仅支持 JPEG 上传（页面会自动转换相册中的照片）");
    }
    const rawMeta = form.get("meta");
    const meta = parseMeta(typeof rawMeta === "string" ? rawMeta : "");
    const exif = parseJpegExif(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    const result = await insertPhoto(owner, {
      name: meta.name || (photo instanceof File ? photo.name : "photo.jpg"),
      album: meta.album,
      bytes,
      thumb: thumbBytes,
      width: meta.width,
      height: meta.height,
      dhash: meta.dhash,
      takenAt: meta.takenAt || exif.takenAt,
      timeSource: meta.takenAt ? meta.timeSource : exif.takenAt ? "EXIF" : meta.timeSource,
      lat: meta.lat ?? exif.lat,
      lon: meta.lon ?? exif.lon,
      cameraMake: meta.cameraMake || exif.cameraMake,
      mime: "image/jpeg",
      lastModified: meta.lastModified,
    });
    return json(result);
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "上传失败", 400);
  }
}

function parseMeta(raw: string): {
  name?: string;
  album?: string;
  width?: number;
  height?: number;
  dhash?: string;
  takenAt?: string | null;
  timeSource?: string | null;
  lat?: number | null;
  lon?: number | null;
  cameraMake?: string | null;
  lastModified?: number | null;
} {
  if (!raw) return {};
  try {
    const data = JSON.parse(raw) as Record<string, unknown>;
    const dhash = typeof data.dhash === "string" && /^[0-9a-f]{16}$/i.test(data.dhash) ? data.dhash.toLowerCase() : "";
    return {
      name: typeof data.name === "string" ? data.name.slice(0, 200) : undefined,
      album: typeof data.album === "string" ? data.album.slice(0, 80) : undefined,
      width: num(data.width),
      height: num(data.height),
      dhash,
      takenAt: typeof data.takenAt === "string" ? data.takenAt.slice(0, 32) : null,
      timeSource: typeof data.timeSource === "string" ? data.timeSource.slice(0, 32) : null,
      lat: num(data.lat) ?? null,
      lon: num(data.lon) ?? null,
      cameraMake: typeof data.cameraMake === "string" ? data.cameraMake.slice(0, 80) : null,
      lastModified: num(data.lastModified) ?? null,
    };
  } catch {
    return {};
  }
}

function num(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return undefined;
}

void MAX_BATCH_UPLOAD;
