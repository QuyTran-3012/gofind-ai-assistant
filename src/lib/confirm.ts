import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { db, tx } from "./db";
import { getListing, snapshotHash, type Listing } from "./listings";
import { maskText } from "./phone";
import { getSettings, userId } from "./settings";
import { completeConfirmed, replaceConfirmation, cancelConfirmation } from "./plan-state";

export type Commit =
  | { action: "book_viewing"; listing_id: string; slot: string }
  | { action: "send_message"; listing_id: string; body: string };
export type Card = {
  id: string;
  token: string;
  params: Commit;
  listing: { title: string; address_hint: string; price_vnd: number };
  slot_options: string[];
};
export type Deny =
  | "not_renter"
  | "bad_token"
  | "not_pending"
  | "wrong_owner"
  | "listing_changed"
  | "listing_inactive"
  | "slot_unavailable"
  | "invalid_params";

const datetime = z.iso.datetime({ offset: true });
const commitSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("book_viewing"), listing_id: z.string().trim().min(1), slot: datetime }),
  z.strictObject({
    action: z.literal("send_message"),
    listing_id: z.string().trim().min(1),
    body: z.string().trim().transform(maskText).pipe(z.string().min(1).max(600)),
  }),
]);
type Confirmation = {
  id: string;
  action: Commit["action"];
  params_json: string;
  snapshot_hash: string;
  token_hash: string;
  session_id: string;
  user_id: string;
  plan_id: string | null;
  status: string;
  created_at: string;
};
type Failure = { deny: Deny };

function normalize(value: unknown): Commit | null {
  const parsed = commitSchema.safeParse(value);
  if (!parsed.success) return null;
  const c = parsed.data;
  if (c.action === "send_message") return c;
  return {
    ...c,
    slot: new Date(Date.parse(c.slot) + 7 * 3600_000)
      .toISOString()
      .replace(/\.000Z$/, "Z")
      .replace(/Z$/, "+07:00"),
  };
}

function digest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function matchesToken(token: string, stored: string): boolean {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(stored)) return false;
  return timingSafeEqual(Buffer.from(digest(token), "hex"), Buffer.from(stored, "hex"));
}

function audit(event: string, data: Record<string, unknown>): string {
  const id = randomUUID();
  db()
    .prepare("INSERT INTO audit (id, at, event, json) VALUES (?, ?, ?, ?)")
    .run(id, getSettings().now, `confirmation_${event}`, maskText(JSON.stringify(data)));
  return id;
}

function denied(operation: string, id: string | null, deny: Deny): Failure {
  // Never log the supplied token or unvalidated caller parameters.
  audit("denied", { operation, id: z.uuid().safeParse(id).success ? id : null, deny });
  return { deny };
}

function pending(id: string, authentication?: { token: string }): Confirmation | Failure {
  const settings = getSettings();
  if (settings.role !== "renter") return { deny: "not_renter" };
  const row = db().prepare("SELECT * FROM confirmations WHERE id = ?").get(id) as Confirmation | undefined;
  if (!row || row.status !== "pending") return { deny: "not_pending" };
  if (row.session_id !== settings.sessionId || row.user_id !== userId(settings)) return { deny: "wrong_owner" };
  if (authentication && !matchesToken(authentication.token, row.token_hash)) return { deny: "bad_token" };
  return row;
}

function currentListing(c: Commit, snapshot?: string): Listing | Failure {
  const listing = getListing(c.listing_id);
  if (!listing || listing.status !== "active") return { deny: "listing_inactive" };
  if (snapshot !== undefined && snapshotHash(c.listing_id) !== snapshot) return { deny: "listing_changed" };
  return listing;
}

function slotDenial(c: Commit): Failure | null {
  return c.action === "book_viewing" && !freeSlots(c.listing_id).includes(c.slot) ? { deny: "slot_unavailable" } : null;
}

function storedParams(row: Confirmation): Commit | null {
  try {
    const c = normalize(JSON.parse(row.params_json));
    return c?.action === row.action ? c : null;
  } catch {
    return null;
  }
}

function makeCard(id: string, token: string, params: Commit, listing: Listing): Card {
  return {
    id,
    token,
    params,
    listing: { title: listing.title, address_hint: listing.address_hint, price_vnd: listing.price_vnd },
    slot_options: freeSlots(params.listing_id),
  };
}

function insert(c: Commit, planId: string | null, listing: Listing): Card {
  const id = randomUUID();
  const token = randomBytes(32).toString("base64url");
  const settings = getSettings();
  db()
    .prepare(
      `INSERT INTO confirmations
    (id, action, params_json, snapshot_hash, token_hash, session_id, user_id, plan_id, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    )
    .run(
      id,
      c.action,
      JSON.stringify(c),
      snapshotHash(c.listing_id),
      digest(token),
      settings.sessionId,
      userId(settings),
      planId,
      settings.now,
    );
  return makeCard(id, token, c, listing);
}

export function propose(c: Commit, planId: string | null): Card | { deny: Deny } {
  return tx(() => {
    if (getSettings().role !== "renter") return denied("propose", null, "not_renter");
    const params = normalize(c);
    if (!params) return denied("propose", null, "invalid_params");
    const listing = currentListing(params);
    if ("deny" in listing) return denied("propose", null, listing.deny);
    const blocked = slotDenial(params);
    if (blocked) return denied("propose", null, blocked.deny);
    const card = insert(params, planId, listing);
    audit("proposed", { id: card.id, params, plan_id: planId });
    return card;
  });
}

export function edit(id: string, token: string, c: Commit): Card | { deny: Deny } {
  return tx(() => {
    const row = pending(id, { token });
    if ("deny" in row) return denied("edit", id, row.deny);
    const previous = storedParams(row);
    if (!previous) return denied("edit", id, "invalid_params");
    const original = currentListing(previous, row.snapshot_hash);
    if ("deny" in original) return denied("edit", id, original.deny);
    const params = normalize(c);
    if (!params) return denied("edit", id, "invalid_params");
    const listing = currentListing(params);
    if ("deny" in listing) return denied("edit", id, listing.deny);
    const blocked = slotDenial(params);
    if (blocked) return denied("edit", id, blocked.deny);
    const next = insert(params, row.plan_id, listing);
    db().prepare("UPDATE confirmations SET status = 'replaced' WHERE id = ?").run(id);
    audit("edited", { id, replacement_id: next.id, params });
    if (row.plan_id) replaceConfirmation(row.plan_id, id, next);
    return next;
  });
}

export function cancel(id: string): void {
  tx(() => {
    const row = pending(id);
    if ("deny" in row) {
      denied("cancel", id, row.deny);
      return;
    }
    db().prepare("UPDATE confirmations SET status = 'cancelled' WHERE id = ?").run(id);
    audit("cancelled", { id });
    if (row.plan_id) cancelConfirmation(row.plan_id, id);
  });
}

export function reissue(id: string): Card | { deny: Deny } {
  return tx(() => {
    const row = pending(id);
    if ("deny" in row) return denied("reissue", id, row.deny);
    const params = storedParams(row);
    if (!params) return denied("reissue", id, "invalid_params");
    const listing = currentListing(params, row.snapshot_hash);
    if ("deny" in listing) return denied("reissue", id, listing.deny);
    const blocked = slotDenial(params);
    if (blocked) return denied("reissue", id, blocked.deny);
    const token = randomBytes(32).toString("base64url");
    db().prepare("UPDATE confirmations SET token_hash = ? WHERE id = ?").run(digest(token), id);
    audit("reissued", { id });
    return makeCard(id, token, params, listing);
  });
}

export function execute(
  id: string,
  token: string,
): { ok: true; ref: string; audit_id: string } | { ok: false; deny: Deny } {
  return tx(() => {
    const fail = (deny: Deny): { ok: false; deny: Deny } => ({ ok: false, ...denied("execute", id, deny) });
    const row = pending(id, { token });
    if ("deny" in row) return fail(row.deny);
    // Only this immutable DB record supplies commitment parameters.
    const params = storedParams(row);
    if (!params) return fail("invalid_params");
    const listing = currentListing(params, row.snapshot_hash);
    if ("deny" in listing) return fail(listing.deny);
    const blocked = slotDenial(params);
    if (blocked) return fail(blocked.deny);
    const ref = randomUUID();
    db().prepare("UPDATE confirmations SET status = 'used' WHERE id = ?").run(id);
    if (params.action === "book_viewing") {
      db()
        .prepare("INSERT INTO bookings (id, listing_id, slot, user_id, confirmation_id) VALUES (?, ?, ?, ?, ?)")
        .run(ref, params.listing_id, params.slot, row.user_id, id);
    } else {
      db()
        .prepare("INSERT INTO sent_messages (id, listing_id, body, user_id, confirmation_id) VALUES (?, ?, ?, ?, ?)")
        .run(ref, params.listing_id, params.body, row.user_id, id);
    }
    const audit_id = audit("executed", { id, ref, params });
    if (row.plan_id)
      completeConfirmed(
        row.plan_id,
        id,
        params.action === "book_viewing" ? { booking_id: ref, audit_id } : { message_id: ref, audit_id },
      );
    return { ok: true, ref, audit_id };
  });
}

export function invalidatePending(reason: string): number {
  return tx(() => {
    const rows = db().prepare("SELECT id FROM confirmations WHERE status = 'pending' ORDER BY rowid").all() as {
      id: string;
    }[];
    db().prepare("UPDATE confirmations SET status = 'invalidated' WHERE status = 'pending'").run();
    for (const { id } of rows) audit("invalidated", { id, reason: maskText(reason) });
    return rows.length;
  });
}

export function freeSlots(listingId: string, from?: string, to?: string): string[] {
  const listing = getListing(listingId);
  if (!listing || listing.status !== "active") return [];
  function bound(value: string | undefined, end: boolean): number {
    if (value === undefined) return end ? Infinity : -Infinity;
    if (z.iso.date().safeParse(value).success)
      return Date.parse(`${value}T00:00:00+07:00`) + (end ? 86_400_000 - 1 : 0);
    return datetime.safeParse(value).success ? Date.parse(value) : NaN;
  }
  const start = bound(from, false);
  const end = bound(to, true);
  const now = Date.parse(getSettings().now);
  const booked = new Set(
    (db().prepare("SELECT slot FROM bookings WHERE listing_id = ?").all(listingId) as { slot: string }[]).map(
      (row) => row.slot,
    ),
  );
  return [...new Set(listing.viewing_slots)]
    .filter((slot) => {
      const time = Date.parse(slot);
      return time > now && time >= start && time <= end && !booked.has(slot);
    })
    .sort((a, b) => Date.parse(a) - Date.parse(b));
}

export function listPending(): { id: string; params: Commit }[] {
  const settings = getSettings();
  if (settings.role !== "renter") return [];
  const rows = db()
    .prepare("SELECT * FROM confirmations WHERE status = 'pending' AND session_id = ? AND user_id = ? ORDER BY rowid")
    .all(settings.sessionId, userId(settings)) as Confirmation[];
  return rows.flatMap((row) => {
    const params = storedParams(row);
    return params ? [{ id: row.id, params }] : [];
  });
}
