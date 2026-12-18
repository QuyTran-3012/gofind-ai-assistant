import { effectiveBudget, type Brief, type Key, type Values } from "./brief";
import { daysBetween } from "./dates";
import type { Listing, Place } from "./listings";
import { fold } from "./text";

export type Ranked = { id: string; score: number; reasons: string[]; stale_price: boolean };
const compareId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function haversine(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((a.lat - b.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((a.lng - b.lng) * rad) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, h)));
}

// Extract only labelled physical identifiers. Prose is data, never instructions.
function identifiers(l: Listing): { floors: Set<string>; units: Set<string> } {
  const floors = new Set<string>();
  const units = new Set<string>();
  for (const field of [l.title, l.address_hint, l.description]) {
    const text = fold(field);
    for (const m of text.matchAll(/\b(?:tang|lau|floor)\s*(?:thu\s*|so\s*|[:#-]\s*)?(\d+[a-z]?)\b/g)) {
      floors.add(m[1].replace(/^0+(?=\d)/, ""));
    }
    // Preserve the distinction between “cần” (need) and “căn” before folding.
    const unitText = fold(field.normalize("NFC").replace(/(?<!\p{L})cần(?!\p{L})/giu, " "));
    for (const m of unitText.matchAll(
      /\b(ma\s+can(?:\s+ho)?|can\s+ho|can|unit|apartment|apt)\s*(so\s*|[:#-]\s*)?([a-z]*(?:-(?=\d))?\d+[a-z\d]*(?:[.-][a-z\d]+)*)\b/g,
    )) {
      const code = m[3];
      const explicit = m[1].startsWith("ma ") || ["unit", "apartment", "apt"].includes(m[1]) || !!m[2];
      // Bare “căn” needs a code-shaped token, not a room count or area.
      if (!explicit && !/^(?:[a-z]+-?\d+[a-z\d]*(?:[.-][a-z\d]+)*|\d{3,}[a-z]?)$/.test(code)) continue;
      if (
        /^\d+(?:pn|m2|m²|br)$/i.test(code) ||
        /^\s*(?:phong|pn|ngu|nguoi|thang|m2|m²|bedrooms?)\b/.test(unitText.slice(m.index! + m[0].length))
      )
        continue;
      units.add(code.replace(/^0+(?=\d)/, ""));
    }
  }
  return { floors, units };
}

const pets = (policy: Listing["pet_policy"]): string[] => {
  switch (policy) {
    case "unknown":
      return ["none", "cat", "dog"];
    case "none":
      return ["none"];
    case "cat_ok":
      return ["cat"];
    case "dog_ok":
      return ["dog"];
    case "all_ok":
      return ["cat", "dog"];
  }
};

function duplicates(a: Listing, b: Listing): boolean {
  if (
    a.bedrooms !== b.bedrooms ||
    Math.abs(a.size_m2 - b.size_m2) > 2 ||
    haversine(a, b) >= 0.03 ||
    (a.contact.owner_id !== b.contact.owner_id &&
      Math.abs(a.price_vnd - b.price_vnd) / Math.min(a.price_vnd, b.price_vnd) >= 0.03) ||
    !pets(a.pet_policy).some((p) => pets(b.pet_policy).includes(p))
  )
    return false;
  const x = identifiers(a),
    y = identifiers(b);
  return (["floors", "units"] as const).every(
    (key) =>
      x[key].size === 0 ||
      y[key].size === 0 ||
      (key === "floors"
        ? [...x[key]].some((value) => y[key].has(value))
        : [...x[key]].every((value) => y[key].has(value)) && [...y[key]].every((value) => x[key].has(value))),
  );
}

function value<K extends Key>(b: Brief, key: K): Values[K] | null {
  return b[key].status === "missing" ? null : (b[key].value as Values[K] | null);
}

function fits(l: Listing, b: Brief, ignorePets = false): boolean {
  const areas = value(b, "areas"),
    max = effectiveBudget(b),
    min = value(b, "budget_min");
  const bedrooms = value(b, "bedrooms"),
    size = value(b, "min_size"),
    pet = value(b, "pets");
  return (
    l.status === "active" &&
    (!areas?.length || areas.some((area) => fold(area) === fold(l.area))) &&
    (max === null || l.price_vnd <= max) &&
    (min === null || l.price_vnd >= min) &&
    (bedrooms === null || (bedrooms.op === "eq" ? l.bedrooms === bedrooms.n : l.bedrooms >= bedrooms.n)) &&
    (size === null || l.size_m2 >= size) &&
    (ignorePets ||
      pet === null ||
      (l.pet_policy !== "unknown" && (pet === "both" ? l.pet_policy === "all_ok" : pets(l.pet_policy).includes(pet))))
  );
}

export function search(
  ls: Listing[],
  b: Brief,
): { matches: Listing[]; merged: Record<string, string[]>; unknownPets: number } {
  const groups: Listing[][] = [];
  // Complete-link groups prevent an ambiguous listing from bridging distinct units.
  for (const l of [...ls].sort((a, b) => compareId(b.price_updated_at, a.price_updated_at) || compareId(a.id, b.id))) {
    const group = groups.find((g) => g.every((other) => duplicates(l, other)));
    if (group) group.push(l);
    else groups.push([l]);
  }
  const merged: Record<string, string[]> = {};
  const matches: Listing[] = [];
  let unknownPets = 0;
  for (const group of groups) {
    const representative = { ...group[0] };
    if (representative.pet_policy === "unknown") {
      representative.pet_policy = group.find((l) => l.pet_policy !== "unknown")?.pet_policy ?? "unknown";
    }
    if (group.length > 1)
      Object.defineProperty(merged, representative.id, {
        value: group
          .slice(1)
          .map((l) => l.id)
          .sort(compareId),
        enumerable: true,
      });
    if (fits(representative, b)) matches.push(representative);
    else if (value(b, "pets") !== null && representative.pet_policy === "unknown" && fits(representative, b, true))
      unknownPets++;
  }
  return { matches: matches.sort((a, b) => compareId(a.id, b.id)), merged, unknownPets };
}

export function distancesKm(ls: Listing[], p: Place): Record<string, number> {
  return Object.fromEntries(ls.map((l) => [l.id, Math.round(haversine(l, p) * 1.3 * 10) / 10]));
}

export function rank(
  ls: Listing[],
  b: Brief,
  dist: Record<string, number> | null,
  now: string,
  limit: number,
): Ranked[] {
  const budget = effectiveBudget(b);
  const scored = ls.map((l) => {
    let weighted = (25 * Math.min(l.size_m2, 100)) / 100;
    let weight = 25;
    const reasons: string[] = [];
    if (budget !== null && budget > 0) {
      weighted += 40 * Math.max(0, 1 - l.price_vnd / budget);
      weight += 40;
      reasons.push(
        `Giá ${l.price_vnd.toLocaleString("vi-VN")} đ/tháng, ${Math.round((l.price_vnd / budget) * 100)}% ngân sách`,
      );
    }
    const km = dist && Object.hasOwn(dist, l.id) ? dist[l.id] : undefined;
    if (km !== undefined && Number.isFinite(km) && km >= 0) {
      weighted += 35 * (1 - Math.min(km, 15) / 15);
      weight += 35;
      reasons.push(`Khoảng cách ước tính ${km.toLocaleString("vi-VN", { maximumFractionDigits: 1 })} km`);
    }
    reasons.push(`Diện tích ${l.size_m2} m²`);
    const stale_price = daysBetween(l.price_updated_at, now) > 30;
    if (stale_price) reasons.push("Giá cập nhật hơn 30 ngày trước, cần kiểm tra lại");
    return { id: l.id, score: (weighted / weight) * 100, reasons, stale_price, price: l.price_vnd };
  });
  return scored
    .sort(
      (a, b) =>
        Number(a.stale_price) - Number(b.stale_price) ||
        b.score - a.score ||
        a.price - b.price ||
        compareId(a.id, b.id),
    )
    .slice(0, Math.max(0, Math.floor(limit)))
    .map(({ price: _price, ...result }) => result);
}

export function rankByPrice(listings: Listing[], now: string, limit: number): Ranked[] {
  return [...listings]
    .sort((a, b) => a.price_vnd - b.price_vnd || compareId(a.id, b.id))
    .slice(0, limit)
    .map((listing) => ({
      id: listing.id,
      score: 0,
      reasons: ["Xếp theo giá tăng dần"],
      stale_price: daysBetween(listing.price_updated_at, now) > 30,
    }));
}

export function relaxations(ls: Listing[], b: Brief): { key: Key; value: Values[Key] | null; count: number }[] {
  const result: { key: Key; value: Values[Key] | null; count: number }[] = [];
  const propose = (key: Key, next: Values[Key] | null) => {
    const changed: Brief = {
      ...b,
      [key]: { ...b[key], value: next, status: next === null ? "missing" : "confirmed", conflict: null },
    };
    const count = search(ls, changed).matches.length;
    if (count > 0) result.push({ key, value: next, count });
  };
  const budget = effectiveBudget(b);
  if (budget !== null) {
    const trial = { ...b, budget_max: { ...b.budget_max, value: null, status: "missing" as const, conflict: null } };
    const prices = [...new Set(search(ls, trial).matches.map((listing) => listing.price_vnd))]
      .filter((price) => price > budget)
      .sort((a, b) => a - b)
      .slice(0, 2);
    for (const price of prices) propose("budget_max", price);
  }
  for (const key of ["areas", "budget_min", "bedrooms", "pets", "commute_to", "min_size"] as const) {
    if (value(b, key) !== null) propose(key, null);
  }
  return result;
}
