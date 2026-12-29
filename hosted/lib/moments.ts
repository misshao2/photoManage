export type MomentPhoto = {
  path: string;
  taken_at?: string | null;
  place?: string | null;
  lat?: number | null;
  lon?: number | null;
  label?: string | null;
};

const LABELS = ["截图", "人像", "风景", "其他"] as const;

export function placeKeyOf(photo: MomentPhoto): string {
  const place = (photo.place || "").trim();
  if (place) return place;
  if (photo.lat != null && photo.lon != null) {
    return `坐标 ${Number(photo.lat).toFixed(2)}, ${Number(photo.lon).toFixed(2)}`;
  }
  return "地点未知";
}

type Key = [string, string];

export function buildMoments(photos: MomentPhoto[]): Array<{
  id: string;
  title: string;
  date_label: string;
  place: string;
  count: number;
  counts: Record<string, number>;
  cover: string;
  date_start: string;
  date_end: string;
  photos: MomentPhoto[];
}> {
  const byKey = new Map<string, MomentPhoto[]>();
  const keyOf = (place: string, day: string) => `${place}\0${day}`;
  for (const photo of photos) {
    const day = (photo.taken_at || "").slice(0, 10) || "日期未知";
    const place = placeKeyOf(photo);
    const key = keyOf(place, day);
    const bucket = byKey.get(key);
    if (bucket) bucket.push(photo);
    else byKey.set(key, [photo]);
  }

  const parent = new Map<string, string>();
  for (const key of byKey.keys()) parent.set(key, key);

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
    if (ra === rb) return;
    const dayA = ra.split("\0")[1] ?? "";
    const dayB = rb.split("\0")[1] ?? "";
    parent.set(rb, dayA <= dayB ? ra : rb);
  };

  const byPlace = new Map<string, string[]>();
  for (const key of byKey.keys()) {
    const [place, day] = key.split("\0") as Key;
    if (day === "日期未知") continue;
    const days = byPlace.get(place);
    if (days) days.push(day);
    else byPlace.set(place, [day]);
  }
  for (const [place, days] of byPlace) {
    days.sort();
    for (let i = 0; i < days.length - 1; i += 1) {
      const a = days[i];
      const b = days[i + 1];
      const da = Date.parse(`${a}T00:00:00Z`);
      const db = Date.parse(`${b}T00:00:00Z`);
      if (!Number.isNaN(da) && !Number.isNaN(db) && Math.abs(db - da) <= 86400000) {
        union(keyOf(place, a), keyOf(place, b));
      }
    }
  }

  const groups = new Map<string, MomentPhoto[]>();
  for (const [key, items] of byKey) {
    const root = find(key);
    const existing = groups.get(root);
    if (existing) existing.push(...items);
    else groups.set(root, [...items]);
  }

  const moments = [];
  for (const members of groups.values()) {
    members.sort((a, b) => `${b.taken_at || ""}\0${b.path}`.localeCompare(`${a.taken_at || ""}\0${a.path}`));
    const dates = [...new Set(members.map((p) => (p.taken_at || "").slice(0, 10)).filter(Boolean))].sort();
    const place = placeKeyOf(members[0]);
    let title: string;
    let dateLabel: string;
    if (!dates.length) {
      title = `日期未知 · ${place}`;
      dateLabel = "日期未知";
    } else if (dates.length === 1) {
      title = `${dates[0]} · ${place}`;
      dateLabel = dates[0];
    } else {
      title = `${dates[0]} — ${dates[dates.length - 1]} · ${place}`;
      dateLabel = `${dates[0]} — ${dates[dates.length - 1]}`;
    }
    const counts = Object.fromEntries(LABELS.map((lab) => [lab, members.filter((p) => p.label === lab).length]));
    const cover = members.find((p) => p.label === "风景") ?? members[0];
    moments.push({
      id: `${dateLabel}|${place}`,
      title,
      date_label: dateLabel,
      place,
      count: members.length,
      counts,
      cover: cover.path,
      date_start: dates[0] ?? "",
      date_end: dates[dates.length - 1] ?? "",
      photos: members,
    });
  }
  moments.sort((a, b) => `${b.date_start || "0000"}${b.title}`.localeCompare(`${a.date_start || "0000"}${a.title}`));
  return moments;
}
