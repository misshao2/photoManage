export type DedupPhoto = {
  id: string;
  sha256: string;
  dhash: string;
  size: number;
  path: string;
  taken_at?: string | null;
};

export type DedupMark = { id: string; dup_group: string | null; dup_role: string | null };

function hamming(a: string, b: string): number {
  if (!a || !b || a.length !== b.length) return 64;
  let dist = 0;
  for (let i = 0; i < a.length; i += 1) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) {
      dist += x & 1;
      x >>= 1;
    }
  }
  return dist;
}

export { hamming };

export function recomputeGroups(rows: DedupPhoto[], threshold = 5): DedupMark[] {
  if (!rows.length) return [];
  const parent = new Map<string, string>();
  for (const row of rows) parent.set(row.id, row.id);
  const find = (x: string): string => {
    let cur = x;
    while (parent.get(cur) !== cur) {
      const next = parent.get(cur);
      if (!next) break;
      parent.set(cur, parent.get(next) ?? next);
      cur = next;
    }
    return cur;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };

  const bySha = new Map<string, DedupPhoto[]>();
  for (const row of rows) {
    const list = bySha.get(row.sha256);
    if (list) list.push(row);
    else bySha.set(row.sha256, [row]);
  }
  for (const group of bySha.values()) {
    for (let i = 1; i < group.length; i += 1) union(group[0].id, group[i].id);
  }

  const byDate = new Map<string, DedupPhoto[]>();
  for (const row of rows) {
    const day = (row.taken_at || "").slice(0, 10);
    if (!day) continue;
    const list = byDate.get(day);
    if (list) list.push(row);
    else byDate.set(day, [row]);
  }
  const dates = [...byDate.keys()].sort();
  for (let i = 0; i < dates.length; i += 1) {
    const bucket = [...(byDate.get(dates[i]) ?? [])];
    if (i + 1 < dates.length) {
      const nxt = Date.parse(`${dates[i + 1]}T00:00:00Z`);
      const cur = Date.parse(`${dates[i]}T00:00:00Z`);
      if (!Number.isNaN(nxt) && !Number.isNaN(cur) && nxt - cur <= 86400000) {
        bucket.push(...(byDate.get(dates[i + 1]) ?? []));
      }
    }
    for (let a = 0; a < bucket.length; a += 1) {
      for (let b = a + 1; b < bucket.length; b += 1) {
        const left = bucket[a];
        const right = bucket[b];
        if (left.sha256 === right.sha256) continue;
        if (left.dhash && right.dhash && hamming(left.dhash, right.dhash) <= threshold) {
          union(left.id, right.id);
        }
      }
    }
  }

  const clusters = new Map<string, DedupPhoto[]>();
  for (const row of rows) {
    const root = find(row.id);
    const list = clusters.get(root);
    if (list) list.push(row);
    else clusters.set(root, [row]);
  }

  const exactShas = new Set([...bySha.entries()].filter(([, group]) => group.length > 1).map(([sha]) => sha));
  const marks: DedupMark[] = [];
  let exactCount = 0;
  let nearCount = 0;
  for (const members of clusters.values()) {
    if (members.length < 2) {
      marks.push({ id: members[0].id, dup_group: null, dup_role: null });
      continue;
    }
    const shas = new Set(members.map((m) => m.sha256));
    const hasExact = members.some((m) => exactShas.has(m.sha256));
    const isExact = shas.size === 1;
    const gid = `${isExact || hasExact ? "E" : "N"}-${String(exactCount + nearCount + 1).padStart(4, "0")}`;
    if (isExact || hasExact) exactCount += 1;
    else nearCount += 1;
    const shaFreq = new Map<string, number>();
    for (const m of members) shaFreq.set(m.sha256, (shaFreq.get(m.sha256) ?? 0) + 1);
    const ordered = [...members].sort((a, b) => {
      const freq = (shaFreq.get(b.sha256) ?? 0) - (shaFreq.get(a.sha256) ?? 0);
      if (freq) return freq;
      if (b.size !== a.size) return b.size - a.size;
      return a.path.localeCompare(b.path);
    });
    const primary = ordered[0].id;
    for (const m of members) {
      marks.push({
        id: m.id,
        dup_group: gid,
        dup_role: m.id === primary ? "original" : "duplicate",
      });
    }
  }
  return marks;
}
