import assert from "node:assert/strict";
import { test } from "node:test";
import { hamming, recomputeGroups } from "./dedup.ts";

test("hamming counts bit differences on hex", () => {
  assert.equal(hamming("00", "00"), 0);
  assert.equal(hamming("0f", "00"), 4);
  assert.equal(hamming("ff", "00"), 8);
});

test("recomputeGroups marks exact sha256 duplicates", () => {
  const marks = recomputeGroups([
    { id: "a", sha256: "same", dhash: "aaaa", size: 10, path: "a", taken_at: "2024-01-01" },
    { id: "b", sha256: "same", dhash: "bbbb", size: 20, path: "b", taken_at: "2024-01-01" },
    { id: "c", sha256: "other", dhash: "cccc", size: 5, path: "c", taken_at: "2024-02-01" },
  ]);
  const byId = Object.fromEntries(marks.map((m) => [m.id, m]));
  assert.equal(byId.a.dup_group, byId.b.dup_group);
  assert.ok(byId.a.dup_group?.startsWith("E-"));
  assert.equal(byId.b.dup_role, "original");
  assert.equal(byId.a.dup_role, "duplicate");
  assert.equal(byId.c.dup_group, null);
});
