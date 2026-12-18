import { createHash } from "node:crypto";
import { z } from "zod";
import sampleDataset from "../../data/sample-listings.json";
import { db, tx } from "./db";
import { invalidatePending } from "./confirm";
import { hasPhone, knownPhone, maskDeep, maskText } from "./phone";
import { fold } from "./text";
import type { Settings } from "./settings";

const text = z.string().min(1);
const identifier = text.refine((value) => !hasPhone(value), "Mã không được chứa số điện thoại.");
const latitude = z.number().min(-90).max(90);
const longitude = z.number().min(-180).max(180);
const datetime = z.iso.datetime({ offset: true, local: true });
const timestamp = datetime.transform((value) => {
  const qualified = /(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? value : `${value}+07:00`;
  return new Date(new Date(qualified).getTime() + 7 * 3600_000)
    .toISOString()
    .replace(/\.000Z$/, "Z")
    .replace(/Z$/, "+07:00");
});
const postedAt = z.union([z.iso.date().transform((value) => `${value}T00:00:00+07:00`), timestamp]);
// A price update is a calendar date: keep the source date even with an offset.
const priceDate = z.union([z.iso.date(), datetime.transform((value) => value.slice(0, 10))]);
const listingSchema = z
  .object({
    id: identifier,
    title: text,
    area: text,
    address_hint: z.string().default(""),
    lat: latitude,
    lng: longitude,
    price_vnd: z.number().int().positive(),
    price_updated_at: priceDate,
    bedrooms: z.number().int().nonnegative(),
    size_m2: z.number().positive(),
    pet_policy: z.enum(["none", "cat_ok", "dog_ok", "all_ok", "unknown"]),
    description: z
      .string()
      .nullish()
      .transform((value) => value ?? ""),
    contact: z.object({ owner_id: identifier, name: text, phone: text }),
    viewing_slots: z.array(timestamp),
    posted_at: postedAt,
    status: text,
  })
  .superRefine((listing, ctx) => {
    const { redact } = knownPhone(listing.contact.phone);
    if (redact(listing.id) !== listing.id)
      ctx.addIssue({ code: "custom", path: ["id"], message: "Mã không được chứa số liên hệ." });
    if (redact(listing.contact.owner_id) !== listing.contact.owner_id)
      ctx.addIssue({ code: "custom", path: ["contact", "owner_id"], message: "Mã không được chứa số liên hệ." });
  });
const placeSchema = z.object({
  id: text,
  name: text,
  aliases: z.array(z.string()).default([]),
  lat: latitude,
  lng: longitude,
});
export type Listing = z.infer<typeof listingSchema>;
export type Place = z.infer<typeof placeSchema>;
export type ImportReport = {
  ok: boolean;
  error?: string;
  added: number;
  replaced: number;
  skipped: { index: number; id: string | null; reason: string }[];
  places: number;
};

/** This module is the sole boundary for reading raw listing data. */
function rawListing(id: string): Listing | null {
  const row = db().prepare("SELECT json FROM listings WHERE id = ?").get(id) as { json: string } | undefined;
  return row ? (JSON.parse(row.json) as Listing) : null;
}

function rawListings(): Listing[] {
  return (db().prepare("SELECT json FROM listings ORDER BY id").all() as { json: string }[]).map(
    (row) => JSON.parse(row.json) as Listing,
  );
}

export function importDataset(json: unknown, mode: "append" | "replace"): ImportReport {
  const report: ImportReport = { ok: false, added: 0, replaced: 0, skipped: [], places: 0 };
  const parsed = z.object({ listings: z.array(z.unknown()), places: z.array(z.unknown()).optional() }).safeParse(json);
  if (!parsed.success || (mode !== "append" && mode !== "replace")) {
    return { ...report, error: "File dữ liệu phải chứa mảng listings và mảng places nếu có." };
  }
  // Validate the complete envelope and each row before any destructive writes.
  const listings: Listing[] = [];
  const places: Place[] = [];
  function validate<T>(items: unknown[], schema: z.ZodType<T>, output: T[], kind: string): void {
    items.forEach((item, index) => {
      const result = schema.safeParse(item);
      if (result.success) output.push(result.data);
      else {
        const row = item as { id?: unknown; contact?: { phone?: unknown } } | null;
        const id = typeof row?.id === "string" ? row.id : null;
        const phone = kind === "Tin" && typeof row?.contact?.phone === "string" ? knownPhone(row.contact.phone) : null;
        const reasons = result.error.issues.map(
          (issue) => `${issue.path.join(".") || "cấu trúc"}${issue.code === "custom" ? `: ${issue.message}` : ""}`,
        );
        report.skipped.push({
          index,
          id: id && phone ? phone.redact(id) : id,
          reason: `${kind} không hợp lệ: ${reasons.join(", ")}.`,
        });
      }
    });
  }
  validate(parsed.data.listings, listingSchema, listings, "Tin");
  validate(parsed.data.places ?? [], placeSchema, places, "Địa điểm");
  if (mode === "replace" && parsed.data.listings.length > 0 && listings.length === 0) {
    return maskDeep({ ...report, error: "Không có tin hợp lệ; dữ liệu đang có được giữ nguyên." });
  }
  try {
    tx(() => {
      if (mode === "replace") {
        db().exec(
          "DELETE FROM listings; DELETE FROM places; DELETE FROM known_listings; DELETE FROM last_shown; DELETE FROM bookings;",
        );
      }
      const exists = db().prepare("SELECT 1 FROM listings WHERE id = ?");
      const writeListing = db().prepare(
        "INSERT INTO listings (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json",
      );
      for (const listing of listings) {
        if (exists.get(listing.id)) report.replaced++;
        else report.added++;
        writeListing.run(listing.id, JSON.stringify(listing));
      }
      const writePlace = db().prepare(
        "INSERT INTO places (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json",
      );
      for (const place of places) writePlace.run(place.id, JSON.stringify(place));
      report.places = new Set(places.map((place) => place.id)).size;
      invalidatePending("dataset_imported");
    });
    report.ok = true;
  } catch {
    // Database errors may embed imported values. Never expose the original error.
    report.added = 0;
    report.replaced = 0;
    report.places = 0;
    report.error = "Không thể nạp dữ liệu; dữ liệu đang có được giữ nguyên.";
  }
  return maskDeep(report);
}

export function loadSample(): void {
  const result = importDataset(sampleDataset, "replace");
  if (!result.ok) throw new Error("Không thể nạp dữ liệu mẫu.");
}

function maskListing(listing: Listing): Listing {
  const phone = knownPhone(listing.contact.phone);
  const safe = maskDeep(listing, (text) => maskText(phone.redact(text)));
  safe.contact.phone = phone.masked;
  return safe;
}

/** Free text can repeat a listed number that the general recognizer does not know. */
export function listingPhoneRedactor(): (text: string) => string {
  const phones = [...new Set(rawListings().map((listing) => listing.contact.phone))].map(knownPhone);
  return (text) => phones.reduce((safe, phone) => phone.redact(safe), text);
}

export function listActive(): Listing[] {
  return rawListings()
    .filter((listing) => listing.status === "active")
    .map(maskListing);
}

export function getListing(id: string): Listing | null {
  const listing = rawListing(id);
  return listing ? maskListing(listing) : null;
}

export function getListingFor(id: string, s: Settings): Listing | null {
  const listing = rawListing(id);
  if (!listing) return null;
  const safe = maskListing(listing);
  // The sole raw value allowed out is the contact phone for this exact owner.
  if (s.role === "owner" && s.ownerId !== null && s.ownerId === listing.contact.owner_id) {
    safe.contact.phone = listing.contact.phone;
  }
  return safe;
}

export function snapshotHash(id: string): string | null {
  const listing = rawListing(id);
  if (!listing) return null;
  return createHash("sha256")
    .update(JSON.stringify([listing.price_vnd, listing.address_hint, listing.contact.owner_id, listing.status]))
    .digest("hex");
}

function rawPlaces(): Place[] {
  return (db().prepare("SELECT json FROM places ORDER BY id").all() as { json: string }[]).map(
    (row) => JSON.parse(row.json) as Place,
  );
}

export function listPlaces(): Place[] {
  return maskDeep(rawPlaces());
}

export function listOwners(): { owner_id: string; name: string }[] {
  const owners = new Map<string, { owner_id: string; name: string }>();
  for (const listing of rawListings()) {
    const { owner_id, name } = maskListing(listing).contact;
    if (!owners.has(owner_id)) owners.set(owner_id, { owner_id, name });
  }
  return maskDeep([...owners.values()]);
}

export function findPlace(c: { place_id: string | null; label: string }): Place | null {
  const places = rawPlaces();
  const label = fold(c.label);
  const matches = (place: Place) => [place.name, ...place.aliases].some((name) => fold(name) === label);
  return maskDeep(places.find((place) => place.id === c.place_id && matches(place)) ?? places.find(matches) ?? null);
}

export function getLastShown(userId: string): { sessionId: string; ids: string[] } | null {
  const row = db().prepare("SELECT session_id, json FROM last_shown WHERE user_id = ?").get(userId) as
    { session_id: string; json: string } | undefined;
  return row ? maskDeep({ sessionId: row.session_id, ids: JSON.parse(row.json) as string[] }) : null;
}

export function setLastShown(userId: string, sessionId: string, ids: string[]): void {
  db()
    .prepare(
      "INSERT INTO last_shown (user_id, session_id, json) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET session_id = excluded.session_id, json = excluded.json",
    )
    .run(userId, sessionId, JSON.stringify(maskDeep(ids)));
}

/** Version 1 included hidden matches. Keep only rows backed by a known rendered card. */
export function pruneLegacyKnown(): void {
  db().exec(`
    DELETE FROM known_listings AS known
    WHERE NOT EXISTS (
      SELECT 1 FROM last_shown AS shown, json_each(shown.json) AS card
      WHERE shown.user_id = known.user_id AND card.value = known.listing_id
    ) AND NOT EXISTS (
      SELECT 1
      FROM plans AS plan
      JOIN messages AS msg ON msg.session_id = plan.session_id AND msg.turn = plan.turn
      JOIN json_each(msg.json, '$.cards') AS card
      WHERE plan.user_id = known.user_id AND msg.role = 'assistant'
        AND json_extract(card.value, '$.listing_id') = known.listing_id
    )
  `);
}

export function getKnown(userId: string): Set<string> {
  const rows = db().prepare("SELECT listing_id FROM known_listings WHERE user_id = ? ORDER BY rowid").all(userId) as {
    listing_id: string;
  }[];
  return new Set(rows.map((row) => maskText(row.listing_id)));
}

export function addKnown(userId: string, ids: string[]): void {
  tx(() => {
    const write = db().prepare("INSERT OR IGNORE INTO known_listings (user_id, listing_id) VALUES (?, ?)");
    for (const id of ids) write.run(userId, maskText(id));
  });
}
