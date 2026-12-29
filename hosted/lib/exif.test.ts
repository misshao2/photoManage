import assert from "node:assert/strict";
import { test } from "node:test";
import { parseJpegExif } from "./exif.ts";

test("non-jpeg buffers yield empty exif", () => {
  const buf = new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer;
  const meta = parseJpegExif(buf);
  assert.equal(meta.takenAt, null);
  assert.equal(meta.cameraMake, null);
});
