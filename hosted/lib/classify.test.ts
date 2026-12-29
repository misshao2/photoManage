import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyPhoto } from "./classify.ts";

test("filename screenshot wins", () => {
  const result = classifyPhoto({ name: "截屏 2024-01-01.png" });
  assert.equal(result.label, "截图");
});

test("camera make defaults to scenery", () => {
  const result = classifyPhoto({ name: "IMG_001.jpg", cameraMake: "Apple" });
  assert.equal(result.label, "风景");
});

test("unknown images fall into other", () => {
  const result = classifyPhoto({ name: "pic.jpg" });
  assert.equal(result.label, "其他");
});
