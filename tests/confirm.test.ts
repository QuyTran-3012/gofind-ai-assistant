import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, test } from "vitest";
import {
  cancel,
  edit,
  execute,
  freeSlots,
  invalidatePending,
  listPending,
  propose,
  reissue,
  type Card,
  type Commit,
} from "@/lib/confirm";
import { db, resetForTest, tx } from "@/lib/db";
import { getListing, importDataset, type Listing } from "@/lib/listings";
import { getSettings, newSession, setSettings } from "@/lib/settings";

const NOW = "2026-12-17T09:00:00+07:00";
const FIRST = "2026-12-20T10:00:00+07:00";
const SECOND = "2026-12-20T14:00:00+07:00";
const THIRD = "2026-12-21T10:00:00+07:00";
const listing: Listing = {
  id: "test-home",
  title: "Căn hộ 0900000123",
  area: "Gò Vấp",
  address_hint: "Gần công viên 0900000123",
  lat: 10.83,
  lng: 106.67,
  price_vnd: 9_000_000,
  price_updated_at: "2026-12-10",
  bedrooms: 2,
  size_m2: 55,
  pet_policy: "cat_ok",
  description: "Có ban công",
  contact: { owner_id: "test-owner", name: "An", phone: "0900000123" },
  viewing_slots: [THIRD, SECOND, FIRST, FIRST, "2026-12-16T10:00:00+07:00", NOW],
  posted_at: "2026-12-01T08:30:00+07:00",
  status: "active",
};
const booking = (slot = FIRST): Commit => ({ action: "book_viewing", listing_id: listing.id, slot });
const message = (body = "Mình muốn xem căn hộ."): Commit => ({ action: "send_message", listing_id: listing.id, body });
const count = (table: string) => (db().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const row = (id: string) =>
  db().prepare("SELECT * FROM confirmations WHERE id = ?").get(id) as {
    id: string;
    params_json: string;
    token_hash: string;
    snapshot_hash: string;
    status: string;
    plan_id: string | null;
  };
const audits = () =>
  db().prepare("SELECT event, json FROM audit ORDER BY rowid").all() as { event: string; json: string }[];
function card(result: Card | { deny: string }): Card {
  expect(result).not.toHaveProperty("deny");
  if ("deny" in result) throw new Error(result.deny);
  return result;
}
const create = (params = booking()) => card(propose(params, null));

beforeEach(() => {
  resetForTest();
  setSettings({ now: NOW });
  expect(importDataset({ listings: [listing] }, "replace").ok).toBe(true);
});

test("xác nhận đúng → một lịch hẹn, đúng tham số trên thẻ, có audit", () => {
  const proposed = card(propose(booking(), "test-plan"));
  expect(proposed.listing).toEqual({
    title: "Căn hộ 090****123",
    address_hint: "Gần công viên 090****123",
    price_vnd: 9_000_000,
  });
  expect(proposed.slot_options).toEqual([FIRST, SECOND, THIRD]);
  expect(row(proposed.id)).toMatchObject({ status: "pending", plan_id: "test-plan" });
  expect(count("bookings")).toBe(0);
  const result = execute(proposed.id, proposed.token);
  expect(result).toMatchObject({ ok: true });
  if (!result.ok) throw new Error(result.deny);
  expect(db().prepare("SELECT * FROM bookings").all()).toEqual([
    {
      id: result.ref,
      listing_id: listing.id,
      slot: FIRST,
      user_id: "renter",
      confirmation_id: proposed.id,
    },
  ]);
  expect(row(proposed.id).status).toBe("used");
  expect(db().prepare("SELECT * FROM audit WHERE id = ?").get(result.audit_id)).toMatchObject({ at: NOW });
  expect(audits()).toHaveLength(2);
});

test("token ngẫu nhiên 32 byte, DB và audit chỉ lưu băm SHA-256", () => {
  const first = create();
  const next = create();
  expect(Buffer.from(first.token, "base64url")).toHaveLength(32);
  expect(first.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(first.token).not.toBe(next.token);
  expect(row(first.id).token_hash).toBe(createHash("sha256").update(first.token).digest("hex"));
  expect(JSON.stringify([row(first.id), audits()])).not.toContain(first.token);
});

test.each(["", "wrong-token", "x".repeat(43)])("token sai %j → bad_token; không ghi lịch; audit từ chối", (token) => {
  const proposed = create();
  expect(execute(proposed.id, token)).toEqual({ ok: false, deny: "bad_token" });
  expect(count("bookings")).toBe(0);
  expect(row(proposed.id).status).toBe("pending");
  expect(audits().at(-1)?.json).toContain("bad_token");
  expect(audits().at(-1)?.json).not.toContain(proposed.token);
});

test.each([undefined, null, 123, {}])("token thiếu hoặc sai kiểu %j không được bỏ qua xác thực", (value) => {
  const proposed = create();
  const token = value as string;
  expect(execute(proposed.id, token)).toEqual({ ok: false, deny: "bad_token" });
  expect(edit(proposed.id, token, booking(SECOND))).toEqual({ deny: "bad_token" });
  expect(count("bookings")).toBe(0);
  expect(row(proposed.id).status).toBe("pending");
});

test("dùng lại token → not_pending, vẫn một lịch hẹn", () => {
  const proposed = create();
  expect(execute(proposed.id, proposed.token).ok).toBe(true);
  expect(execute(proposed.id, proposed.token)).toEqual({ ok: false, deny: "not_pending" });
  expect(count("bookings")).toBe(1);
});

test("execute bỏ qua mọi tham số ngoài id và token, kể cả khi caller sửa thẻ", () => {
  const proposed = create();
  proposed.params = booking(SECOND);
  const invoke = execute as (...args: unknown[]) => ReturnType<typeof execute>;
  expect(invoke(proposed.id, proposed.token, booking(THIRD)).ok).toBe(true);
  expect(db().prepare("SELECT slot FROM bookings").get()).toEqual({ slot: FIRST });
});

test("sửa giờ → thẻ mới giữ plan, token cũ bị từ chối, chỉ đặt giờ mới", () => {
  const old = card(propose(booking(), "test-plan"));
  const next = card(edit(old.id, old.token, booking(SECOND)));
  expect(next.id).not.toBe(old.id);
  expect(next.token).not.toBe(old.token);
  expect(row(old.id).status).toBe("replaced");
  expect(row(old.id).params_json).toBe(JSON.stringify(booking()));
  expect(row(next.id).plan_id).toBe("test-plan");
  expect(execute(old.id, old.token)).toEqual({ ok: false, deny: "not_pending" });
  expect(execute(next.id, old.token)).toEqual({ ok: false, deny: "bad_token" });
  expect(execute(next.id, next.token).ok).toBe(true);
  expect(db().prepare("SELECT slot FROM bookings").all()).toEqual([{ slot: SECOND }]);
  expect(audits().some((item) => item.event.includes("edit"))).toBe(true);
});

test("sửa sai token hoặc tham số không làm mất thẻ đang chờ", () => {
  const old = create();
  expect(edit(old.id, "wrong-token", booking(SECOND))).toEqual({ deny: "bad_token" });
  expect(edit(old.id, old.token, booking("2026-12-22T10:00:00+07:00"))).toEqual({ deny: "slot_unavailable" });
  expect(row(old.id).status).toBe("pending");
  expect(count("confirmations")).toBe(1);
});

test.each(["đổi vai", "phiên mới", "nạp append", "nạp replace", "đổi đồng hồ"])(
  "%s → thẻ cũ hết hiệu lực",
  (change) => {
    const proposed = create();
    if (change === "đổi vai") {
      setSettings({ role: "guest" });
      setSettings({ role: "renter" });
    }
    if (change === "phiên mới") newSession();
    if (change === "nạp append") expect(importDataset({ listings: [listing] }, "append").ok).toBe(true);
    if (change === "nạp replace") expect(importDataset({ listings: [listing] }, "replace").ok).toBe(true);
    if (change === "đổi đồng hồ") setSettings({ now: "2026-12-17T10:00:00+07:00" });
    expect(row(proposed.id).status).toBe("invalidated");
    expect(execute(proposed.id, proposed.token)).toEqual({ ok: false, deny: "not_pending" });
    expect(reissue(proposed.id)).toEqual({ deny: "not_pending" });
    expect(listPending()).toEqual([]);
    expect(count("bookings")).toBe(0);
  },
);

test("cài đặt không đổi vai/giờ và import hỏng giữ thẻ hợp lệ", () => {
  const proposed = create();
  setSettings({ role: "renter", now: NOW, taskId: "another-task" });
  expect(importDataset({ listings: "bad" }, "replace").ok).toBe(false);
  expect(importDataset({ listings: [{ id: "bad" }] }, "replace").ok).toBe(false);
  expect(execute(proposed.id, proposed.token).ok).toBe(true);
});

test.each(["session_id", "user_id"])("khác %s → wrong_owner dù thẻ còn pending", (field) => {
  const proposed = create();
  db().prepare(`UPDATE confirmations SET ${field} = ? WHERE id = ?`).run("another-owner", proposed.id);
  expect(execute(proposed.id, proposed.token)).toEqual({ ok: false, deny: "wrong_owner" });
  expect(reissue(proposed.id)).toEqual({ deny: "wrong_owner" });
  expect(edit(proposed.id, proposed.token, booking(SECOND))).toEqual({ deny: "wrong_owner" });
  cancel(proposed.id);
  expect(row(proposed.id).status).toBe("pending");
  expect(listPending()).toEqual([]);
  expect(count("bookings")).toBe(0);
});

test.each(["price_vnd", "address_hint", "contact.owner_id"])(
  "tin đổi %s mà thẻ chưa bị hủy → listing_changed",
  (field) => {
    const proposed = create();
    const value = field === "price_vnd" ? 10_000_000 : "updated";
    db().prepare("UPDATE listings SET json = json_set(json, ?, ?) WHERE id = ?").run(`$.${field}`, value, listing.id);
    expect(reissue(proposed.id)).toEqual({ deny: "listing_changed" });
    expect(execute(proposed.id, proposed.token)).toEqual({ ok: false, deny: "listing_changed" });
    expect(count("bookings")).toBe(0);
  },
);

test.each(["inactive", "deleted"])(
  "tin %s → propose, reissue, execute đều listing_inactive trước listing_changed",
  (state) => {
    const proposed = create();
    if (state === "inactive")
      db()
        .prepare(
          "UPDATE listings SET json = json_set(json, '$.status', 'inactive', '$.price_vnd', 10000000) WHERE id = ?",
        )
        .run(listing.id);
    else db().prepare("DELETE FROM listings WHERE id = ?").run(listing.id);
    expect(propose(booking(), null)).toEqual({ deny: "listing_inactive" });
    expect(reissue(proposed.id)).toEqual({ deny: "listing_inactive" });
    expect(execute(proposed.id, proposed.token)).toEqual({ ok: false, deny: "listing_inactive" });
    expect(freeSlots(listing.id)).toEqual([]);
    expect(count("bookings")).toBe(0);
  },
);

test("hai thẻ cùng khung giờ → thẻ thứ hai slot_unavailable", () => {
  const first = create();
  const second = create();
  expect(execute(first.id, first.token).ok).toBe(true);
  expect(execute(second.id, second.token)).toEqual({ ok: false, deny: "slot_unavailable" });
  expect(propose(booking(), null)).toEqual({ deny: "slot_unavailable" });
  expect(reissue(second.id)).toEqual({ deny: "slot_unavailable" });
  // Editing a blocked card must still allow choosing another free slot.
  const next = card(edit(second.id, second.token, booking(SECOND)));
  expect(execute(next.id, next.token).ok).toBe(true);
  expect(count("bookings")).toBe(2);
});

test.each(["2026-12-16T10:00:00+07:00", NOW, "2026-12-22T10:00:00+07:00"])(
  "giờ đã qua, đúng hiện tại hoặc ngoài tin %s không tạo thẻ",
  (slot) => {
    expect(propose(booking(slot), null)).toEqual({ deny: "slot_unavailable" });
    expect(count("confirmations")).toBe(0);
  },
);

test("execute kiểm tra lại giờ hiện tại và giờ còn thuộc tin", () => {
  const proposed = create();
  // Bypass the normal settings invalidation to exercise execute's own check.
  db().prepare("UPDATE kv SET json = json_set(json, '$.now', ?) WHERE key = 'settings'").run(FIRST);
  expect(execute(proposed.id, proposed.token)).toEqual({ ok: false, deny: "slot_unavailable" });
  db().prepare("UPDATE kv SET json = json_set(json, '$.now', ?) WHERE key = 'settings'").run(NOW);
  db().prepare("UPDATE listings SET json = json_set(json, '$.viewing_slots', json('[]')) WHERE id = ?").run(listing.id);
  expect(execute(proposed.id, proposed.token)).toEqual({ ok: false, deny: "slot_unavailable" });
  expect(count("bookings")).toBe(0);
});

test.each(["guest", "owner"] as const)("%s → not_renter cho mọi thao tác thẻ", (role) => {
  const proposed = create();
  // Keep the card pending to verify the role check independently.
  db()
    .prepare("UPDATE kv SET json = json_set(json, '$.role', ?, '$.ownerId', 'test-owner') WHERE key = 'settings'")
    .run(role);
  expect(propose(booking(), null)).toEqual({ deny: "not_renter" });
  expect(execute(proposed.id, proposed.token)).toEqual({ ok: false, deny: "not_renter" });
  expect(reissue(proposed.id)).toEqual({ deny: "not_renter" });
  expect(edit(proposed.id, proposed.token, booking(SECOND))).toEqual({ deny: "not_renter" });
  cancel(proposed.id);
  expect(row(proposed.id).status).toBe("pending");
  expect(listPending()).toEqual([]);
  expect(count("bookings")).toBe(0);
});

test("tin nhắn có số → thẻ, DB và tin gửi cùng bản đã che", () => {
  const proposed = create(message("Liên hệ 0900000123 hoặc 0900.000.124."));
  expect(proposed.params).toEqual(message("Liên hệ 090****123 hoặc 090****124."));
  expect(JSON.parse(row(proposed.id).params_json)).toEqual(proposed.params);
  const result = execute(proposed.id, proposed.token);
  expect(result.ok).toBe(true);
  expect(db().prepare("SELECT listing_id, body, user_id, confirmation_id FROM sent_messages").all()).toEqual([
    {
      listing_id: listing.id,
      body: "Liên hệ 090****123 hoặc 090****124.",
      user_id: "renter",
      confirmation_id: proposed.id,
    },
  ]);
  expect(count("bookings")).toBe(0);
  expect(JSON.stringify([row(proposed.id), audits()])).not.toContain("0900000123");
});

test.each(["", "   ", "a".repeat(601)])("nội dung sai độ dài %j → invalid_params", (body) => {
  expect(propose(message(body), null)).toEqual({ deny: "invalid_params" });
  expect(count("confirmations")).toBe(0);
});

test.each([1, 600])("tin nhắn %i ký tự hợp lệ", (length) => {
  const proposed = create(message("a".repeat(length)));
  expect(execute(proposed.id, proposed.token).ok).toBe(true);
});

test("nội dung dài hơn 600 ký tự sau khi che bị từ chối ngay ở propose và edit", () => {
  const body = Array(85).fill("a@b.co").join(" ");
  expect(body.length).toBeLessThanOrEqual(600);
  expect(propose(message(body), null)).toEqual({ deny: "invalid_params" });
  expect(count("confirmations")).toBe(0);
  const proposed = create(message());
  expect(edit(proposed.id, proposed.token, message(body))).toEqual({ deny: "invalid_params" });
  expect(count("confirmations")).toBe(1);
  expect(row(proposed.id).status).toBe("pending");
  expect(execute(proposed.id, proposed.token).ok).toBe(true);
});

test.each([
  null,
  {},
  { action: "delete", listing_id: listing.id },
  { ...booking(), slot: "2026-02-30T10:00:00+07:00" },
  { ...booking(), slot: "2026-12-20T10:00:00" },
  { ...booking(), listing_id: "" },
  { ...booking(), body: "extra" },
  { ...message(), body: 123 },
])("tham số runtime sai cấu trúc → invalid_params: %j", (value) => {
  expect(propose(value as Commit, null)).toEqual({ deny: "invalid_params" });
  expect(count("confirmations")).toBe(0);
});

test("giờ offset khác chuẩn hóa về +07:00 trước khi lưu", () => {
  const proposed = create(booking("2026-12-20T03:00:00Z"));
  expect(proposed.params).toEqual(booking());
  expect(execute(proposed.id, proposed.token).ok).toBe(true);
});

test("tải lại trang: reissue giữ id, params, snapshot, plan và created_at, đổi token", () => {
  const old = card(propose(booking(), "test-plan"));
  const before = row(old.id);
  const next = card(reissue(old.id));
  expect(next).toEqual({ ...old, token: next.token });
  expect(next.token).not.toBe(old.token);
  expect(row(old.id)).toEqual({ ...before, token_hash: row(old.id).token_hash });
  expect(row(old.id).token_hash).not.toBe(before.token_hash);
  expect(execute(old.id, old.token)).toEqual({ ok: false, deny: "bad_token" });
  expect(execute(next.id, next.token).ok).toBe(true);
  expect(count("confirmations")).toBe(1);
});

test("hủy chỉ thẻ đúng chủ, có audit; hủy lại không đổi lịch sử", () => {
  const proposed = create();
  cancel(proposed.id);
  expect(row(proposed.id).status).toBe("cancelled");
  expect(audits().at(-1)?.event).toContain("cancel");
  cancel(proposed.id);
  expect(execute(proposed.id, proposed.token)).toEqual({ ok: false, deny: "not_pending" });
  expect(count("bookings")).toBe(0);
});

test("ID không tồn tại bị từ chối và không tạo cam kết", () => {
  expect(execute("missing", "wrong-token")).toEqual({ ok: false, deny: "not_pending" });
  expect(edit("missing", "wrong-token", booking())).toEqual({ deny: "not_pending" });
  expect(reissue("missing")).toEqual({ deny: "not_pending" });
  expect(() => cancel("missing")).not.toThrow();
  expect(count("bookings")).toBe(0);
});

test("audit từ chối chỉ lưu ID dạng UUID, không lưu chuỗi caller tùy ý", () => {
  const id = "test-key-not-real";
  execute(id, "wrong-token");
  edit(id, "wrong-token", booking());
  reissue(id);
  cancel(id);
  expect(audits()).toHaveLength(4);
  for (const item of audits()) {
    expect(JSON.parse(item.json).id).toBeNull();
    expect(item.json).not.toContain(id);
  }
  const proposed = create();
  execute(proposed.id, "wrong-token");
  expect(JSON.parse(audits().at(-1)!.json).id).toBe(proposed.id);
});

test("freeSlots bỏ giờ đã đặt, đã qua, trùng; khoảng ngày và datetime tính cả hai đầu", () => {
  expect(freeSlots(listing.id)).toEqual([FIRST, SECOND, THIRD]);
  expect(freeSlots(listing.id, "2026-12-20", "2026-12-20")).toEqual([FIRST, SECOND]);
  expect(freeSlots(listing.id, FIRST, SECOND)).toEqual([FIRST, SECOND]);
  expect(freeSlots(listing.id, SECOND)).toEqual([SECOND, THIRD]);
  expect(freeSlots(listing.id, undefined, FIRST)).toEqual([FIRST]);
  expect(freeSlots(listing.id, "bad")).toEqual([]);
  expect(freeSlots(listing.id, THIRD, FIRST)).toEqual([]);
  const proposed = create();
  execute(proposed.id, proposed.token);
  expect(freeSlots(listing.id)).toEqual([SECOND, THIRD]);
  expect(freeSlots("missing")).toEqual([]);
});

test("listPending chỉ có id và params của thẻ đang chờ đúng phiên, không lộ token", () => {
  const first = create();
  const second = create(message());
  expect(listPending()).toEqual([
    { id: first.id, params: first.params },
    { id: second.id, params: second.params },
  ]);
  listPending()[0].params.listing_id = "modified";
  expect(listPending()[0].params).toEqual(booking());
  cancel(first.id);
  expect(listPending()).toEqual([{ id: second.id, params: second.params }]);
});

test("invalidatePending trả số thẻ bị vô hiệu, giữ thẻ used và che lý do audit", () => {
  const used = create();
  execute(used.id, used.token);
  create(booking(SECOND));
  create(message());
  expect(invalidatePending("đổi dữ liệu 0900000123")).toBe(2);
  expect(invalidatePending("again")).toBe(0);
  expect(row(used.id).status).toBe("used");
  expect(listPending()).toEqual([]);
  expect(JSON.stringify(audits())).not.toContain("0900000123");
});

test.each(["book_viewing", "send_message"] as const)("lỗi ghi audit rollback %s và giữ thẻ pending", (action) => {
  const proposed = create(action === "book_viewing" ? booking() : message());
  db().exec(
    "CREATE TEMP TRIGGER reject_confirm_audit BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT, 'blocked'); END",
  );
  try {
    expect(() => execute(proposed.id, proposed.token)).toThrow();
    expect(row(proposed.id).status).toBe("pending");
    expect(count("bookings")).toBe(0);
    expect(count("sent_messages")).toBe(0);
  } finally {
    db().exec("DROP TRIGGER reject_confirm_audit");
  }
  expect(execute(proposed.id, proposed.token).ok).toBe(true);
});

test("lỗi audit rollback edit, reissue, cancel, settings, session và import", () => {
  const proposed = create();
  const before = row(proposed.id);
  const settings = getSettings();
  db().exec(
    "CREATE TEMP TRIGGER reject_changes_audit BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT, 'blocked'); END",
  );
  try {
    expect(() => edit(proposed.id, proposed.token, booking(SECOND))).toThrow();
    expect(() => reissue(proposed.id)).toThrow();
    expect(() => cancel(proposed.id)).toThrow();
    expect(() => setSettings({ role: "guest" })).toThrow();
    expect(() => newSession()).toThrow();
    expect(importDataset({ listings: [{ ...listing, price_vnd: 10_000_000 }] }, "replace").ok).toBe(false);
    expect(row(proposed.id)).toEqual(before);
    expect(count("confirmations")).toBe(1);
    expect(getSettings()).toEqual(settings);
    expect(getListing(listing.id)?.price_vnd).toBe(listing.price_vnd);
  } finally {
    db().exec("DROP TRIGGER reject_changes_audit");
  }
});

test("confirm chạy trong transaction ngoài; rollback ngoài phục hồi thẻ và lịch", () => {
  const proposed = create();
  expect(() =>
    tx(() => {
      expect(execute(proposed.id, proposed.token).ok).toBe(true);
      throw new Error("rollback outer");
    }),
  ).toThrow("rollback outer");
  expect(row(proposed.id).status).toBe("pending");
  expect(count("bookings")).toBe(0);
  expect(execute(proposed.id, proposed.token).ok).toBe(true);
});

test("chỉ confirm.ts ghi bookings và sent_messages trong src", () => {
  function sourceFiles(directory: string): string[] {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const path = join(directory, entry.name);
      return entry.isDirectory() ? sourceFiles(path) : /\.[cm]?[jt]sx?$/.test(path) ? [path] : [];
    });
  }
  expect(
    sourceFiles("src").filter((path) => /INSERT\s+INTO\s+(bookings|sent_messages)\b/i.test(readFileSync(path, "utf8"))),
  ).toEqual(["src/lib/confirm.ts"]);
});

// Task 10: plan transitions share the confirmation's existing transaction.
import { buildPlan } from "@/lib/plan";
import { loadPlan, completeConfirmed, replaceConfirmation, cancelConfirmation } from "@/lib/plan-state";
import { runPlan, startPlan, resumePlan } from "@/lib/execute";
import { rt } from "@/lib/runtime";
import type { Understanding } from "@/lib/extract";

async function waitingPlan() {
  const u: Understanding = {
    source: "rules",
    ref: null,
    unclear: [],
    ops: [],
    when: { from: "2026-12-20", to: "2026-12-20", quote: "20/12" },
    steps: ["search", "distance", "compare", "slots", "draft_message", "book_viewing"],
  };
  const p = buildPlan(u, { planId: "confirm-plan", taskId: "T1", now: NOW, listingId: listing.id });
  const s = startPlan(p, u, { turn: 1, ms: 0 }, rt().epoch);
  await runPlan(p, s, rt().epoch);
  const resumed = await resumePlan(p.plan_id, { listing_id: listing.id, slot: FIRST }, rt().epoch);
  if (resumed.waiting?.input !== "confirmation") throw new Error("Thiếu thẻ");
  const proposed = card(reissue(resumed.waiting.confirmation_id));
  return { p, proposed };
}
const plan = () => loadPlan("confirm-plan")!;

test("cập nhật plan lỗi → rollback lịch, audit thành công và trạng thái thẻ", async () => {
  const { proposed } = await waitingPlan();
  const before = plan();
  const oldAudits = audits();
  db().exec(
    "CREATE TRIGGER reject_plan_update BEFORE UPDATE OF state_json ON plans BEGIN SELECT RAISE(ABORT, 'plan update failed'); END",
  );
  try {
    expect(() => execute(proposed.id, proposed.token)).toThrow("plan update failed");
    expect(count("bookings")).toBe(0);
    expect(row(proposed.id).status).toBe("pending");
    expect(audits()).toEqual(oldAudits);
    expect(plan()).toEqual(before);
  } finally {
    db().exec("DROP TRIGGER reject_plan_update");
  }
  expect(execute(proposed.id, proposed.token).ok).toBe(true);
  expect(plan().state.steps.S8.status).toBe("done");
});

test("xác nhận bị từ chối → S8 vẫn chờ thẻ cũ", async () => {
  const { proposed } = await waitingPlan();
  const before = plan();
  expect(execute(proposed.id, "wrong-token")).toEqual({ ok: false, deny: "bad_token" });
  expect(plan()).toEqual(before);
  expect(plan().state.steps.S8.status).toBe("waiting_user");
});

test("sửa giờ: S7/waiting trỏ thẻ mới; xác nhận mới → S8 done với output đủ", async () => {
  const { proposed } = await waitingPlan();
  const next = card(edit(proposed.id, proposed.token, booking(SECOND)));
  expect(plan().state.steps.S7.output).toEqual({ confirmation_id: next.id, params: next.params });
  expect(plan().state.waiting).toEqual({ step: "S8", input: "confirmation", confirmation_id: next.id });
  expect(execute(proposed.id, proposed.token)).toEqual({ ok: false, deny: "not_pending" });
  const result = execute(next.id, next.token);
  if (!result.ok) throw new Error(result.deny);
  expect(plan().state.steps.S8).toMatchObject({
    status: "done",
    output: { booking_id: result.ref, audit_id: result.audit_id },
  });
  expect(plan().state.waiting).toBeNull();
  expect(db().prepare("SELECT slot FROM bookings").get()).toMatchObject({ slot: SECOND });
});

test("hủy thẻ đúng → S8 skipped, waiting null; reissue không cần đổi kế hoạch", async () => {
  const { proposed } = await waitingPlan();
  const before = plan();
  card(reissue(proposed.id));
  expect(plan()).toEqual(before);
  cancel(proposed.id);
  expect(plan().state.steps.S8.status).toBe("skipped");
  expect(plan().state.waiting).toBeNull();
});

test("gửi nháp riêng khi S8 chờ đặt lịch → gửi được, S8 vẫn chờ", async () => {
  await waitingPlan();
  const before = plan();
  const msg = card(propose(message(), "confirm-plan"));
  const sent = execute(msg.id, msg.token);
  expect(sent.ok).toBe(true);
  expect(count("sent_messages")).toBe(1);
  expect(plan()).toEqual(before);
  expect(plan().state.steps.S8.status).toBe("waiting_user");
});

test("sửa/hủy thẻ khác trong cùng plan không đổi bước đang chờ", async () => {
  await waitingPlan();
  const before = plan();
  const unrelated = card(propose(message(), "confirm-plan"));
  const next = card(edit(unrelated.id, unrelated.token, message("Nội dung khác")));
  expect(plan()).toEqual(before);
  cancel(next.id);
  expect(plan()).toEqual(before);
});

test("complete/replace/cancel với ID không khớp hoặc plan không có → không đổi", async () => {
  const { proposed } = await waitingPlan();
  const before = plan();
  for (const id of ["not-this-card", "missing-plan"]) {
    completeConfirmed(id === "missing-plan" ? id : "confirm-plan", id, {
      booking_id: "fake-booking",
      audit_id: "fake-audit",
    });
    replaceConfirmation("confirm-plan", id, { id: "replacement", params: booking(SECOND) });
    cancelConfirmation("confirm-plan", id);
  }
  expect(plan()).toEqual(before);
  // Output of a different commitment kind cannot complete a booking step.
  completeConfirmed("confirm-plan", proposed.id, { message_id: "fake-message", audit_id: "fake-audit" });
  expect(plan()).toEqual(before);
});

test("invalidatePending giữ nguyên kế hoạch đang chờ để có thể tạo lại thẻ", async () => {
  await waitingPlan();
  const before = plan();
  invalidatePending("test-invalidated");
  expect(plan()).toEqual(before);
  expect(plan().state.steps.S8.status).toBe("waiting_user");
});

test.each(["edit", "cancel"])("cập nhật plan lỗi trong %s cũng rollback thẻ và audit", async (operation) => {
  const { proposed } = await waitingPlan();
  const before = plan();
  const oldAudits = audits();
  db().exec(
    "CREATE TRIGGER reject_plan_update BEFORE UPDATE OF state_json ON plans BEGIN SELECT RAISE(ABORT, 'plan update failed'); END",
  );
  try {
    expect(() =>
      operation === "edit" ? edit(proposed.id, proposed.token, booking(SECOND)) : cancel(proposed.id),
    ).toThrow("plan update failed");
    expect(row(proposed.id).status).toBe("pending");
    expect(listPending()).toEqual([{ id: proposed.id, params: proposed.params }]);
    expect(audits()).toEqual(oldAudits);
    expect(plan()).toEqual(before);
  } finally {
    db().exec("DROP TRIGGER reject_plan_update");
  }
});
