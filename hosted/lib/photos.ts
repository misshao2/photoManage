import { createHash, randomUUID } from "node:crypto";
import { classifyPhoto } from "./classify";
import { sql } from "./db";
import { recomputeGroups } from "./dedup";
import { parseJpegExif } from "./exif";
import { embedJpegExif } from "./exif-write";
import { MAX_THUMB_BYTES, MAX_UPLOAD_BYTES, TOKEN_TTL_MS } from "./limits";

export type PhotoRow = {
  id: string;
  owner_sub: string;
  album: string;
  name: string;
  mime: string;
  size: number;
  sha256: string;
  dhash: string;
  width: number | null;
  height: number | null;
  format: string | null;
  taken_at: string | null;
  time_source: string | null;
  lat: number | null;
  lon: number | null;
  place: string | null;
  place_source: string | null;
  label: string | null;
  label_conf: number | null;
  label_detail: string | null;
  dup_group: string | null;
  dup_role: string | null;
  deleted_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
  ov_label?: string | null;
  ov_taken_at?: string | null;
  ov_place?: string | null;
};

export type ConfigRow = {
  slideshow_seconds: number;
  dhash_threshold: number;
  viewer_theme: string;
  min_file_kb: number;
  show_undo_dialog: boolean;
};

const DEFAULT_CONFIG: ConfigRow = {
  slideshow_seconds: 4,
  dhash_threshold: 5,
  viewer_theme: "dark",
  min_file_kb: 0,
  show_undo_dialog: false,
};

function asBuffer(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (typeof value === "string") return Buffer.from(value, "base64");
  throw new Error("invalid image bytes");
}

export function publicPhoto(row: PhotoRow) {
  const label = row.ov_label ?? row.label;
  const takenAt = row.ov_taken_at ?? row.taken_at;
  const place = row.ov_place ?? row.place;
  const hasOverride = row.ov_label != null || row.ov_taken_at != null || row.ov_place != null;
  return {
    id: row.id,
    path: row.id,
    album: row.album,
    name: row.name,
    size: row.size,
    sha256: row.sha256,
    dhash: row.dhash,
    width: row.width,
    height: row.height,
    format: row.format,
    taken_at: takenAt,
    time_source: row.ov_taken_at != null ? "人工校正" : row.time_source,
    lat: row.lat,
    lon: row.lon,
    place,
    place_source: row.ov_place != null ? "人工校正" : row.place_source,
    label,
    label_conf: row.ov_label != null ? 1 : row.label_conf,
    label_detail: row.ov_label != null ? "人工校正" : row.label_detail,
    dup_group: row.dup_group,
    dup_role: row.dup_role,
    has_override: hasOverride,
    date_short: (takenAt || "").slice(0, 10),
    missing: false,
  };
}

const PHOTO_SELECT = `
  p.id, p.owner_sub, p.album, p.name, p.mime, p.size, p.sha256, p.dhash,
  p.width, p.height, p.format, p.taken_at, p.time_source, p.lat, p.lon,
  p.place, p.place_source, p.label, p.label_conf, p.label_detail,
  p.dup_group, p.dup_role, p.deleted_at, p.created_at, p.updated_at,
  o.label AS ov_label, o.taken_at AS ov_taken_at, o.place AS ov_place
`;

export async function listPhotos(owner: string, opts: { includeDeleted?: boolean } = {}): Promise<PhotoRow[]> {
  const where = opts.includeDeleted
    ? "p.owner_sub = $1"
    : "p.owner_sub = $1 AND p.deleted_at IS NULL";
  return sql<PhotoRow>(
    `SELECT ${PHOTO_SELECT}
     FROM photos p
     LEFT JOIN overrides o ON o.photo_id = p.id
     WHERE ${where}
     ORDER BY COALESCE(o.taken_at, p.taken_at) DESC NULLS LAST, p.created_at DESC`,
    [owner],
  );
}

export async function getPhoto(owner: string, id: string, includeDeleted = false): Promise<PhotoRow | undefined> {
  const rows = await sql<PhotoRow>(
    `SELECT ${PHOTO_SELECT}
     FROM photos p
     LEFT JOIN overrides o ON o.photo_id = p.id
     WHERE p.owner_sub = $1 AND p.id = $2 ${includeDeleted ? "" : "AND p.deleted_at IS NULL"}
     LIMIT 1`,
    [owner, id],
  );
  return rows[0];
}

export async function getImage(owner: string, id: string, kind: "thumb" | "full") {
  const column = kind === "thumb" ? "thumb" : "bytes";
  const rows = await sql<Record<string, unknown>>(
    `SELECT ${column} AS data, mime FROM photos WHERE owner_sub = $1 AND id = $2 AND deleted_at IS NULL LIMIT 1`,
    [owner, id],
  );
  const row = rows[0];
  if (!row) return undefined;
  let bytes = asBuffer(row.data);
  if (kind === "full") {
    const photo = await getPhoto(owner, id);
    if (photo) {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const current = parseJpegExif(copy.buffer);
      bytes = Buffer.from(
        embedJpegExif(bytes, {
          takenAt: photo.ov_taken_at ?? photo.taken_at ?? current.takenAt,
          lat: photo.lat ?? current.lat,
          lon: photo.lon ?? current.lon,
          cameraMake: current.cameraMake,
          orientation: current.orientation,
        }),
      );
    }
  }
  return {
    bytes,
    mime: kind === "thumb" ? "image/jpeg" : String(row.mime || "image/jpeg"),
  };
}

export async function loadConfig(owner: string): Promise<ConfigRow> {
  const rows = await sql<ConfigRow>(
    `SELECT slideshow_seconds, dhash_threshold, viewer_theme, min_file_kb, show_undo_dialog
     FROM user_config WHERE owner_sub = $1`,
    [owner],
  );
  return rows[0] ? { ...DEFAULT_CONFIG, ...rows[0] } : { ...DEFAULT_CONFIG };
}

export async function saveConfig(owner: string, patch: Partial<ConfigRow>): Promise<ConfigRow> {
  const current = await loadConfig(owner);
  const next: ConfigRow = {
    slideshow_seconds: clamp(patch.slideshow_seconds ?? current.slideshow_seconds, 1, 60),
    dhash_threshold: clamp(patch.dhash_threshold ?? current.dhash_threshold, 0, 16),
    viewer_theme: patch.viewer_theme === "light" || patch.viewer_theme === "dark" ? patch.viewer_theme : current.viewer_theme,
    min_file_kb: clamp(patch.min_file_kb ?? current.min_file_kb, 0, 102400),
    show_undo_dialog: patch.show_undo_dialog ?? current.show_undo_dialog,
  };
  await sql(
    `INSERT INTO user_config (owner_sub, slideshow_seconds, dhash_threshold, viewer_theme, min_file_kb, show_undo_dialog, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,now())
     ON CONFLICT (owner_sub) DO UPDATE SET
       slideshow_seconds = excluded.slideshow_seconds,
       dhash_threshold = excluded.dhash_threshold,
       viewer_theme = excluded.viewer_theme,
       min_file_kb = excluded.min_file_kb,
       show_undo_dialog = excluded.show_undo_dialog,
       updated_at = now()`,
    [owner, next.slideshow_seconds, next.dhash_threshold, next.viewer_theme, next.min_file_kb, next.show_undo_dialog],
  );
  return next;
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export async function refreshDuplicates(owner: string): Promise<void> {
  const cfg = await loadConfig(owner);
  const rows = await listPhotos(owner);
  const marks = recomputeGroups(
    rows.map((r) => ({
      id: r.id,
      sha256: r.sha256,
      dhash: r.dhash,
      size: r.size,
      path: r.id,
      taken_at: r.ov_taken_at ?? r.taken_at,
    })),
    cfg.dhash_threshold,
  );
  for (const mark of marks) {
    await sql("UPDATE photos SET dup_group = $1, dup_role = $2 WHERE id = $3 AND owner_sub = $4", [
      mark.dup_group,
      mark.dup_role,
      mark.id,
      owner,
    ]);
  }
}

export type IncomingPhoto = {
  name: string;
  album?: string;
  bytes: Buffer;
  thumb: Buffer;
  width?: number | null;
  height?: number | null;
  dhash?: string;
  takenAt?: string | null;
  timeSource?: string | null;
  lat?: number | null;
  lon?: number | null;
  cameraMake?: string | null;
  mime?: string | null;
  lastModified?: number | null;
};

export async function insertPhoto(owner: string, incoming: IncomingPhoto): Promise<{ photo: ReturnType<typeof publicPhoto>; duplicate: boolean }> {
  if (incoming.bytes.length > MAX_UPLOAD_BYTES) {
    throw new Error(`单张照片压缩后需小于 ${(MAX_UPLOAD_BYTES / 1e6).toFixed(1)} MB`);
  }
  if (incoming.thumb.length > MAX_THUMB_BYTES) {
    throw new Error("缩略图过大");
  }
  const sha256 = createHash("sha256").update(incoming.bytes).digest("hex");
  const existing = await sql<PhotoRow>(
    "SELECT id FROM photos WHERE owner_sub = $1 AND sha256 = $2 AND deleted_at IS NULL LIMIT 1",
    [owner, sha256],
  );
  if (existing[0]) {
    const photo = await getPhoto(owner, existing[0].id);
    if (!photo) throw new Error("duplicate lookup failed");
    return { photo: publicPhoto(photo), duplicate: true };
  }

  const takenAt = incoming.takenAt || (incoming.lastModified ? formatLocal(incoming.lastModified) : null);
  const timeSource = incoming.takenAt
    ? incoming.timeSource || "EXIF"
    : incoming.lastModified
      ? "文件修改时间"
      : "未知";
  const classified = classifyPhoto({
    name: incoming.name,
    mime: incoming.mime || "image/jpeg",
    width: incoming.width,
    height: incoming.height,
    takenAt,
    cameraMake: incoming.cameraMake,
  });
  const id = randomUUID();
  const album = (incoming.album || "").trim().slice(0, 80);
  const place = incoming.lat != null && incoming.lon != null
    ? `坐标 ${incoming.lat.toFixed(2)}, ${incoming.lon.toFixed(2)}`
    : null;
  const storedBytes = Buffer.from(
    embedJpegExif(incoming.bytes, {
      takenAt,
      lat: incoming.lat,
      lon: incoming.lon,
      cameraMake: incoming.cameraMake,
    }),
  );
  await sql(
    `INSERT INTO photos (
      id, owner_sub, album, name, mime, size, sha256, dhash, width, height, format,
      taken_at, time_source, lat, lon, place, place_source, label, label_conf, label_detail,
      bytes, thumb
    ) VALUES (
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,
      $12,$13,$14,$15,$16,$17,$18,$19,$20,
      $21,$22
    )`,
    [
      id, owner, album, incoming.name.slice(0, 200), "image/jpeg", storedBytes.length, sha256,
      (incoming.dhash || "").slice(0, 32), incoming.width ?? null, incoming.height ?? null, "JPEG",
      takenAt, timeSource,
      incoming.lat ?? null, incoming.lon ?? null, place, place ? "EXIF GPS" : null,
      classified.label, classified.conf, classified.detail,
      storedBytes, incoming.thumb,
    ],
  );
  await refreshDuplicates(owner);
  const photo = await getPhoto(owner, id);
  if (!photo) throw new Error("insert lookup failed");
  return { photo: publicPhoto(photo), duplicate: false };
}

function formatLocal(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export async function setOverride(
  owner: string,
  id: string,
  patch: { label?: string | null; taken_at?: string | null; place?: string | null },
): Promise<void> {
  const photo = await getPhoto(owner, id);
  if (!photo) throw new Error("照片不存在");
  const current = await sql<{ label: string | null; taken_at: string | null; place: string | null }>(
    "SELECT label, taken_at, place FROM overrides WHERE photo_id = $1",
    [id],
  );
  const next = {
    label: patch.label !== undefined ? patch.label || null : current[0]?.label ?? null,
    taken_at: patch.taken_at !== undefined ? patch.taken_at || null : current[0]?.taken_at ?? null,
    place: patch.place !== undefined ? patch.place || null : current[0]?.place ?? null,
  };
  await sql(
    `INSERT INTO overrides (photo_id, owner_sub, label, taken_at, place, updated_at)
     VALUES ($1,$2,$3,$4,$5,now())
     ON CONFLICT (photo_id) DO UPDATE SET
       label = excluded.label, taken_at = excluded.taken_at, place = excluded.place, updated_at = now()`,
    [id, owner, next.label, next.taken_at, next.place],
  );
  await refreshDuplicates(owner);
}

export function albumOptions(photos: ReturnType<typeof publicPhoto>[]): Array<{ path: string; count: number }> {
  const counts = new Map<string, number>();
  for (const photo of photos) {
    if (!photo.album) continue;
    counts.set(photo.album, (counts.get(photo.album) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([path, count]) => ({ path, count }));
}

export function photoStats(photos: ReturnType<typeof publicPhoto>[]) {
  return {
    total: photos.length,
    missing: 0,
    with_gps: photos.filter((p) => p.lat != null).length,
    labels: {
      截图: photos.filter((p) => p.label === "截图").length,
      人像: photos.filter((p) => p.label === "人像").length,
      风景: photos.filter((p) => p.label === "风景").length,
      其他: photos.filter((p) => p.label === "其他").length,
    },
    duplicates: photos.filter((p) => p.dup_role === "duplicate").length,
    overrides: photos.filter((p) => p.has_override).length,
    unknown: photos.filter((p) => !p.taken_at || ["文件修改时间", "未知"].includes(p.time_source || "")).length,
  };
}

export async function listOperations(owner: string, limit = 15) {
  const rows = await sql<{
    id: number | string;
    type: string;
    created_at: Date | string;
    status: string;
    items_json: unknown;
    undone: number;
  }>(
    `SELECT id, type, created_at, status, items_json, undone
     FROM operations WHERE owner_sub = $1 ORDER BY id DESC LIMIT $2`,
    [owner, limit],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    type: row.type,
    created_at: typeof row.created_at === "string" ? row.created_at : row.created_at.toISOString().replace("T", " ").slice(0, 19),
    status: row.status,
    undone: Boolean(row.undone),
    items: Array.isArray(row.items_json) ? row.items_json : [],
  }));
}

export async function previewDelete(owner: string, ids: string[]) {
  const unique = [...new Set(ids.filter(Boolean))].slice(0, 200);
  const items = [];
  let totalSize = 0;
  for (const id of unique) {
    const photo = await getPhoto(owner, id);
    if (!photo) continue;
    items.push({ src: photo.id, name: photo.name, size: photo.size });
    totalSize += photo.size;
  }
  if (!items.length) throw new Error("没有可删除的照片");
  const token = randomUUID();
  await sql(
    "INSERT INTO action_tokens (token, owner_sub, action, payload, expires_at) VALUES ($1,$2,$3,$4,$5)",
    [token, owner, "delete", JSON.stringify(items.map((it) => it.src)), new Date(Date.now() + TOKEN_TTL_MS)],
  );
  return {
    token,
    warning: "将从云端相册永久删除这些照片（可在操作记录中撤销，撤销会恢复照片）。",
    total_files: items.length,
    total_size: totalSize,
    max_batch: 200,
    items,
  };
}

export async function executeDelete(owner: string, token: string, itemIds: string[]) {
  const rows = await sql<{ payload: unknown; expires_at: Date | string }>(
    "SELECT payload, expires_at FROM action_tokens WHERE token = $1 AND owner_sub = $2 AND action = 'delete'",
    [token, owner],
  );
  const row = rows[0];
  if (!row) throw new Error("确认令牌无效或已过期");
  const expires = typeof row.expires_at === "string" ? Date.parse(row.expires_at) : row.expires_at.getTime();
  if (Date.now() > expires) throw new Error("确认令牌已过期，请重新预览");
  const allowed = new Set(parseJsonArray(row.payload));
  const ids = itemIds.filter((id) => allowed.has(id));
  let deleted = 0;
  const restoredItems: string[] = [];
  for (const id of ids) {
    const result = await sql<{ id: string }>(
      "UPDATE photos SET deleted_at = now() WHERE id = $1 AND owner_sub = $2 AND deleted_at IS NULL RETURNING id",
      [id, owner],
    );
    if (result[0]) {
      deleted += 1;
      restoredItems.push(id);
    }
  }
  await sql("DELETE FROM action_tokens WHERE token = $1", [token]);
  const op = await sql<{ id: string | number }>(
    `INSERT INTO operations (owner_sub, type, status, items_json)
     VALUES ($1,'delete','done',$2) RETURNING id`,
    [owner, JSON.stringify(restoredItems)],
  );
  await refreshDuplicates(owner);
  return { ok: true, deleted, total: ids.length, operation_id: Number(op[0]?.id), backup_dir: "云端回收（可撤销）" };
}

export async function undoOperation(owner: string, id: number) {
  const rows = await sql<{ id: number; type: string; items_json: unknown; undone: number }>(
    "SELECT id, type, items_json, undone FROM operations WHERE id = $1 AND owner_sub = $2",
    [id, owner],
  );
  const op = rows[0];
  if (!op) throw new Error("操作不存在");
  if (op.undone) throw new Error("该操作已撤销");
  const ids = parseJsonArray(op.items_json);
  let restored = 0;
  if (op.type === "delete") {
    for (const photoId of ids) {
      const result = await sql<{ id: string }>(
        "UPDATE photos SET deleted_at = NULL WHERE id = $1 AND owner_sub = $2 AND deleted_at IS NOT NULL RETURNING id",
        [photoId, owner],
      );
      if (result[0]) restored += 1;
    }
  }
  await sql("UPDATE operations SET undone = 1, status = 'undone' WHERE id = $1 AND owner_sub = $2", [id, owner]);
  await refreshDuplicates(owner);
  return { ok: true, restored };
}

export async function resetAll(owner: string) {
  const countsRows = await sql<{ photos: string | number; overrides: string | number; operations: string | number }>(
    `SELECT
       (SELECT COUNT(*) FROM photos WHERE owner_sub = $1)::int AS photos,
       (SELECT COUNT(*) FROM overrides WHERE owner_sub = $1)::int AS overrides,
       (SELECT COUNT(*) FROM operations WHERE owner_sub = $1)::int AS operations`,
    [owner],
  );
  const counts = {
    photos: Number(countsRows[0]?.photos ?? 0),
    overrides: Number(countsRows[0]?.overrides ?? 0),
    operations: Number(countsRows[0]?.operations ?? 0),
    geo_cache: 0,
  };
  await sql("DELETE FROM photos WHERE owner_sub = $1", [owner]);
  await sql("DELETE FROM operations WHERE owner_sub = $1", [owner]);
  await sql("DELETE FROM action_tokens WHERE owner_sub = $1", [owner]);
  return { ok: true, cleared: counts, total: counts.photos + counts.overrides + counts.operations, backup: "云端清空，无本地备份文件" };
}

export async function resetPreview(owner: string) {
  const countsRows = await sql<{ photos: string | number; overrides: string | number; operations: string | number }>(
    `SELECT
       (SELECT COUNT(*) FROM photos WHERE owner_sub = $1)::int AS photos,
       (SELECT COUNT(*) FROM overrides WHERE owner_sub = $1)::int AS overrides,
       (SELECT COUNT(*) FROM operations WHERE owner_sub = $1)::int AS operations`,
    [owner],
  );
  return {
    counts: {
      photos: Number(countsRows[0]?.photos ?? 0),
      overrides: Number(countsRows[0]?.overrides ?? 0),
      operations: Number(countsRows[0]?.operations ?? 0),
      geo_cache: 0,
    },
    warning: "将清空该登录账号下的云端照片、校正与操作记录。此操作不可恢复原图。",
  };
}

function parseJsonArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => String(v));
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      return Array.isArray(parsed) ? parsed.map((v) => String(v)) : [];
    } catch {
      return [];
    }
  }
  return [];
}

