import assert from "node:assert/strict";
import { test } from "node:test";
import { parseJpegExif } from "./exif.ts";
import { embedJpegExif } from "./exif-write.ts";

function emptyJpeg(): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
}

test("embedJpegExif writes DateTimeOriginal and GPS that parseJpegExif can read", () => {
  const jpeg = embedJpegExif(emptyJpeg(), {
    takenAt: "2024-05-01 10:20:30",
    lat: 31.2304,
    lon: 121.4737,
    cameraMake: "TestCam",
    orientation: 1,
  });
  const meta = parseJpegExif(jpeg.buffer as ArrayBuffer);
  assert.equal(meta.takenAt, "2024-05-01 10:20:30");
  assert.equal(meta.timeSource, "EXIF");
  assert.equal(meta.cameraMake, "TestCam");
  assert.ok(meta.lat != null && Math.abs(meta.lat - 31.2304) < 0.0002);
  assert.ok(meta.lon != null && Math.abs(meta.lon - 121.4737) < 0.0002);
});

test("re-embedding replaces previous EXIF instead of stacking segments", () => {
  const first = embedJpegExif(emptyJpeg(), { takenAt: "2020-01-01 00:00:00", lat: 1, lon: 2 });
  const second = embedJpegExif(first, { takenAt: "2021-06-15 08:09:10", lat: -33.86, lon: 151.21 });
  const meta = parseJpegExif(second.buffer.slice(second.byteOffset, second.byteOffset + second.byteLength));
  assert.equal(meta.takenAt, "2021-06-15 08:09:10");
  assert.ok(meta.lat != null && Math.abs(meta.lat + 33.86) < 0.0002);
  assert.ok(meta.lon != null && Math.abs(meta.lon - 151.21) < 0.0002);
});

test("photos without time or GPS stay unchanged", () => {
  const src = emptyJpeg();
  const out = embedJpegExif(src, {});
  assert.deepEqual(Array.from(out), Array.from(src));
});
