import assert from "node:assert/strict";
import { test } from "node:test";
import { buildMoments, placeKeyOf } from "./moments.ts";

test("placeKeyOf prefers named place then coordinates", () => {
  assert.equal(placeKeyOf({ path: "a", place: "杭州" }), "杭州");
  assert.equal(placeKeyOf({ path: "a", lat: 30.25, lon: 120.15 }), "坐标 30.25, 120.15");
  assert.equal(placeKeyOf({ path: "a" }), "地点未知");
});

test("buildMoments merges adjacent days at the same place", () => {
  const moments = buildMoments([
    { path: "1", taken_at: "2024-05-01 10:00:00", place: "杭州", label: "风景" },
    { path: "2", taken_at: "2024-05-02 09:00:00", place: "杭州", label: "人像" },
    { path: "3", taken_at: "2024-05-10 09:00:00", place: "杭州", label: "风景" },
    { path: "4", place: "杭州", label: "其他" },
  ]);
  assert.equal(moments.length, 3);
  const merged = moments.find((m) => m.count === 2);
  assert.ok(merged);
  assert.equal(merged?.date_label, "2024-05-01 — 2024-05-02");
  assert.equal(merged?.counts["风景"], 1);
  assert.equal(merged?.counts["人像"], 1);
});
