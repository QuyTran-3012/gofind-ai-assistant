import { beforeEach, expect, test, vi } from "vitest";
import { db, resetForTest } from "@/lib/db";
import { loadBrief } from "@/lib/brief";
import { buildPlan, mergeRequest } from "@/lib/plan";
import { loadPlan, savePlan, type PlanState } from "@/lib/plan-state";
import { closePlan, matchesSchema, replanInactive, reopenSlots, resumePlan, runPlan, startPlan } from "@/lib/execute";
import * as confirmations from "@/lib/confirm";
import * as listings from "@/lib/listings";
import * as ranking from "@/lib/rank";
import { exportLog } from "@/lib/usage-log";
import { newSession, setSettings } from "@/lib/settings";
import { rt, StaleEpochError } from "@/lib/runtime";
import { parseWhen } from "@/lib/dates";
import type { Understanding } from "@/lib/extract";

const now = "2026-12-17T09:00:00+07:00";
const first = "2026-12-19T10:00:00+07:00",
  second = "2026-12-19T15:00:00+07:00",
  other = "2026-12-20T10:00:00+07:00";
function homes(slots = [first, second]): listings.Listing[] {
  return [1, 2, 3].map((i) => ({
    id: `home-${i}`,
    title: `Căn thử ${i}`,
    area: "Khu thử",
    address_hint: `Đường thử ${i}`,
    lat: 10.8 + i / 100,
    lng: 106.7,
    price_vnd: 8_000_000 + i * 1_000_000,
    price_updated_at: "2026-12-16",
    bedrooms: 2,
    size_m2: 80 - i * 10,
    pet_policy: "cat_ok",
    description: "Có ban công 0900000123",
    contact: { owner_id: `owner-${i}`, name: `Chủ ${i}`, phone: "0900000123" },
    viewing_slots: [...slots],
    posted_at: "2026-12-01T08:00:00+07:00",
    status: "active",
  }));
}
function understanding(overrides: Partial<Understanding> = {}): Understanding {
  return {
    source: "rules",
    ref: null,
    unclear: [],
    when: parseWhen("thứ 7 này", now),
    steps: ["search", "distance", "compare", "slots", "draft_message", "book_viewing"],
    ops: [
      { op: "set", key: "areas", value: ["Khu thử"], quote: "Khu thử", inferred: false },
      { op: "set", key: "budget_max", value: 12_000_000, quote: "12 triệu", inferred: false },
      {
        op: "set",
        key: "commute_to",
        value: { place_id: "test-place", label: "Điểm thử" },
        quote: "Điểm thử",
        inferred: false,
      },
    ],
    ...overrides,
  };
}
function begin(u = understanding(), id = "plan-test", replans = 0) {
  const p = buildPlan(u, { planId: id, taskId: "T1", now, listingId: null });
  const s = startPlan(p, u, { turn: 3, ms: 7 }, rt().epoch, replans);
  return { p, s };
}
async function start(u = understanding(), id = "plan-test") {
  const { p, s } = begin(u, id);
  return { p, s: await runPlan(p, s, rt().epoch) };
}
function pendingCard(s: PlanState) {
  expect(s.waiting?.input).toBe("confirmation");
  if (s.waiting?.input !== "confirmation") throw new Error("Chưa có thẻ");
  const result = confirmations.reissue(s.waiting.confirmation_id);
  if ("deny" in result) throw new Error(result.deny);
  return result;
}
function saved(id = "plan-test") {
  const result = loadPlan(id);
  if (!result) throw new Error("Thiếu kế hoạch");
  return result;
}
const count = (table: "bookings" | "sent_messages") =>
  (db().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const replaceHomes = (ls: listings.Listing[]) =>
  expect(
    listings.importDataset(
      { listings: ls, places: [{ id: "test-place", label: "Điểm thử", aliases: [], lat: 10.8, lng: 106.7 }] },
      "replace",
    ).ok,
  ).toBe(true);

beforeEach(() => {
  vi.restoreAllMocks();
  resetForTest();
  setSettings({ now, taskId: "T1" });
  replaceHomes(homes());
});

test("startPlan ghi S0 done theo schema; tổng tokens kể cả retry, không chạy lại S0", async () => {
  for (const [id, input, output] of [
    ["a", 120, 10],
    ["b", 80, 20],
  ] as const) {
    db()
      .prepare(
        "INSERT INTO calls (call_id, plan_id, subtask_id, input_tokens, output_tokens, latency_ms) VALUES (?, 'plan-test', 'S0', ?, ?, 500)",
      )
      .run(id, input, output);
  }
  const { p, s } = begin(
    understanding({
      source: "fallback",
      unclear: [
        { kind: "intent", detail: "Chưa rõ" },
        { kind: "missing", key: "pets", detail: "Thú cưng" },
      ],
    }),
  );
  expect(s.steps.S0).toMatchObject({
    status: "done",
    tokens_used: 230,
    ms: 1007,
    note: "fallback",
    output: { unclear: ["intent", "pets"] },
  });
  expect(matchesSchema(s.steps.S0.output, p.subtasks[0].output_schema)).toBe(true);
  const old = structuredClone(s.steps.S0);
  await runPlan(p, s, rt().epoch);
  expect(s.steps.S0).toEqual(old);
  expect(db().prepare("SELECT turn FROM plans WHERE id = 'plan-test'").get()).toMatchObject({ turn: 3 });
});

test("S0 do luật xử lý → code, tokens 0; nhiều giờ → S7 chờ các cặp căn/giờ", async () => {
  const { p, s } = await start();
  expect(p.subtasks[0].agent).toBe("code");
  expect(s.steps.S0.tokens_used).toBe(0);
  expect(s.steps.S7.status).toBe("waiting_user");
  expect(s.steps.S8.status).toBe("pending");
  expect(s.waiting).toEqual({
    step: "S7",
    input: "slot",
    options: [
      { listing_id: "home-1", slot: first },
      { listing_id: "home-1", slot: second },
    ],
  });
  expect(count("bookings")).toBe(0);
});

test("còn một giờ → có thẻ, S8 chờ; executor không thực thi; confirm mới ghi lịch", async () => {
  replaceHomes(homes([first]));
  const { p, s } = await start();
  expect(s.steps.S8.status).toBe("waiting_user");
  expect(count("bookings")).toBe(0);
  await runPlan(p, s, rt().epoch);
  expect(count("bookings")).toBe(0);
  const card = pendingCard(s);
  const result = confirmations.execute(card.id, card.token);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.deny);
  expect(saved().state.steps.S8).toMatchObject({
    status: "done",
    output: { booking_id: result.ref, audit_id: result.audit_id },
  });
  expect(saved().state.waiting).toBeNull();
  expect(count("bookings")).toBe(1);
});

test("hết lịch → S5 done; options có ngày khác căn 1 và ngày đã chọn căn 2, 3", async () => {
  const ls = homes();
  ls[0].viewing_slots = [other];
  replaceHomes(ls);
  const { s } = await start();
  expect(s.steps.S5).toMatchObject({ status: "done", output: { listing_id: "home-1", slots: [] } });
  expect(s.waiting).toEqual({
    step: "S7",
    input: "slot",
    options: [
      { listing_id: "home-1", slot: other },
      { listing_id: "home-2", slot: first },
      { listing_id: "home-2", slot: second },
      { listing_id: "home-3", slot: first },
      { listing_id: "home-3", slot: second },
    ],
  });
});

test("hết lịch, chọn căn 2 → thẻ, nháp và lịch sau xác nhận đều là căn 2", async () => {
  const ls = homes();
  ls[0].viewing_slots = [other];
  replaceHomes(ls);
  await start();
  const s = await resumePlan("plan-test", { listing_id: "home-2", slot: second }, rt().epoch);
  const card = pendingCard(s);
  expect(card.params).toEqual({ action: "book_viewing", listing_id: "home-2", slot: second });
  expect(s.steps.S6.output).toMatchObject({ listing_id: "home-2" });
  expect((s.steps.S6.output as { draft: string }).draft).toContain('"Căn thử 2"');
  expect((s.steps.S6.output as { draft: string }).draft).toContain("15:00");
  confirmations.execute(card.id, card.token);
  expect(db().prepare("SELECT listing_id, slot FROM bookings").get()).toMatchObject({
    listing_id: "home-2",
    slot: second,
  });
});

test("chọn ngày khác của căn 1 cũng giữ đúng cặp và soạn nháp mới", async () => {
  const ls = homes();
  ls[0].viewing_slots = [other];
  replaceHomes(ls);
  await start();
  const s = await resumePlan("plan-test", { listing_id: "home-1", slot: other }, rt().epoch);
  expect(pendingCard(s).params).toEqual({ action: "book_viewing", listing_id: "home-1", slot: other });
});

test("cặp căn/giờ giả mạo → từ chối, DB không đổi", async () => {
  await start();
  const before = saved();
  await expect(resumePlan("plan-test", { listing_id: "home-2", slot: first }, rt().epoch)).rejects.toThrow(
    "không hợp lệ",
  );
  expect(saved()).toEqual(before);
  expect(confirmations.listPending()).toEqual([]);
});

test("không căn nào khớp → S2 done, S3–S8 skipped", async () => {
  const { s } = await start(
    understanding({ ops: [{ op: "set", key: "areas", value: ["Không có"], quote: "Không có", inferred: false }] }),
  );
  expect(s.steps.S2).toMatchObject({ status: "done", output: { matches: [] } });
  for (let i = 3; i <= 8; i++) expect(s.steps[`S${i}`].status).toBe("skipped");
  expect(s.waiting).toBeNull();
});

test("đổi ngân sách giữa chừng → đóng cũ, giữ bước/ngày, chỉ áp ops mới, không mâu thuẫn", async () => {
  replaceHomes(homes([first]));
  const { s } = await start();
  const card = pendingCard(s);
  const u = mergeRequest(
    s.request,
    understanding({
      ops: [{ op: "replace", key: "budget_max", value: 14_000_000, quote: "nâng lên 14 triệu", inferred: false }],
      steps: ["search"],
      when: null,
    }),
  );
  closePlan("plan-test", rt().epoch);
  const { p, s: next } = begin(u, "new-plan", s.replans + 1);
  await runPlan(p, next, rt().epoch);
  expect(next.replans).toBe(1);
  expect(next.request).toEqual(s.request);
  expect((next.steps.S0.output as { ops: unknown[] }).ops).toEqual(u.ops);
  expect(
    (next.steps.S1.output as { brief: { budget_max: { value: number; conflict: unknown } } }).brief.budget_max,
  ).toMatchObject({ value: 14_000_000, conflict: null });
  expect(loadBrief("renter", now).budget_max.value).toBe(14_000_000);
  expect(saved().state.steps.S8.status).toBe("skipped");
  expect(saved().state.waiting).toBeNull();
  expect(confirmations.reissue(card.id)).toEqual({ deny: "not_pending" });
  expect(
    exportLog()
      .tasks.find((t) => t.task_id === "T1")
      ?.previous_plans.map((p) => p.plan_id),
  ).toContain("plan-test");
});

test("đổi tiêu chí lần thứ 3: caller mở kế hoạch tìm/so sánh, replans 0", async () => {
  const u = understanding();
  const { p, s } = begin(u, "search-only", 3);
  await runPlan(p, s, rt().epoch);
  expect(s.replans).toBe(0);
  expect(p.subtasks.some((t) => t.needs_confirmation)).toBe(false);
  expect(s.steps.S0.note).toContain("đã dừng");
  expect(s.waiting).toBeNull();
  expect(confirmations.listPending()).toHaveLength(0);
});

test("căn 1 ngừng hoạt động trước chọn giờ → replan từ S2, giữ S0/S1, căn 2 lên đầu", async () => {
  const { s } = await start();
  const initial = [s.steps.S0, s.steps.S1];
  const ls = homes();
  ls[0].status = "inactive";
  listings.importDataset({ listings: ls }, "append");
  const next = await resumePlan("plan-test", { listing_id: "home-1", slot: first }, rt().epoch);
  expect(next.replans).toBe(1);
  expect([next.steps.S0, next.steps.S1]).toEqual(initial);
  expect(next.steps.S4.output).toMatchObject({
    ranked: [expect.objectContaining({ id: "home-2" }), expect.anything()],
  });
  expect(next.waiting).toMatchObject({
    input: "slot",
    options: expect.arrayContaining([{ listing_id: "home-2", slot: first }]),
  });
});

test("S5 ném ListingInactiveError → tự tìm lại; quá 2 lần dừng và báo", async () => {
  const get = listings.getListing;
  vi.spyOn(listings, "getListing").mockImplementation((id) => (id === "home-1" ? null : get(id)));
  const { s } = await start();
  expect(s.replans).toBe(2);
  expect(s.waiting).toBeNull();
  expect(s.steps.S5.note).toContain("hết số lần");
  expect(confirmations.listPending()).toEqual([]);
});

test("S7 nhận listing_inactive từ propose → tự replan, không cam kết", async () => {
  replaceHomes(homes([first]));
  vi.spyOn(confirmations, "propose").mockReturnValue({ deny: "listing_inactive" });
  const { s } = await start();
  expect(s.replans).toBe(2);
  expect(s.waiting).toBeNull();
  expect(count("bookings")).toBe(0);
});

test("cuối tuần lấy cả hai ngày; không ngày mặc định 7 ngày và ghi giả định", async () => {
  replaceHomes(homes([first, other]));
  const a = await start(understanding({ when: parseWhen("cuối tuần", now) }));
  expect(a.s.steps.S5.output).toMatchObject({ slots: [first, other] });
  closePlan("plan-test", rt().epoch);
  const b = await start(understanding({ when: null, ops: [] }), "no-date");
  expect(b.p.subtasks[5].inputs).toMatchObject({ from: "2026-12-17", to: "2026-12-23" });
  expect((b.s.steps.S1.output as { assumptions: string[] }).assumptions).toHaveLength(1);
});

test.each([true, false])("giờ ưu tiên 15:00 còn=%s: tự điền nếu khớp, nếu hết thì hỏi", async (available) => {
  replaceHomes(homes(available ? [first, second] : [first]));
  const { s } = await start(understanding({ when: parseWhen("thứ 7 này lúc 3h chiều", now) }));
  if (available) expect(pendingCard(s).params).toMatchObject({ slot: second });
  else expect(s.waiting).toEqual({ step: "S7", input: "slot", options: [{ listing_id: "home-1", slot: first }] });
});

test("reopenSlots hủy thẻ, S7 chờ giờ, S8 pending, giữ căn đã chọn và không tăng replans", async () => {
  const ls = homes();
  ls[0].viewing_slots = [other];
  replaceHomes(ls);
  await start();
  const chosen = await resumePlan("plan-test", { listing_id: "home-2", slot: first }, rt().epoch);
  const card = pendingCard(chosen);
  const s = await reopenSlots("plan-test", parseWhen("chủ nhật này", now), rt().epoch);
  expect(confirmations.reissue(card.id)).toEqual({ deny: "not_pending" });
  expect(s.waiting).toMatchObject({ step: "S7", input: "slot" });
  expect(s.steps.S8.status).toBe("pending");
  expect(s.replans).toBe(0);
  expect(s.steps.S5.output).toMatchObject({ listing_id: "home-2" });
  expect(saved().plan.subtasks[5].inputs).toMatchObject({ from: "2026-12-20", to: "2026-12-20", listing_id: "home-2" });
  const again = await reopenSlots("plan-test", null, rt().epoch);
  expect(again.request.when).toEqual(s.request.when);
});

test.each(["confirm", "cancel"])("đặt và gửi: %s đặt xong mới hiện thẻ gửi; nội dung đúng giờ", async (action) => {
  replaceHomes(homes([first]));
  const { s } = await start(understanding({ steps: [...understanding().steps, "send_message"] }));
  const booking = pendingCard(s);
  expect(booking.params.action).toBe("book_viewing");
  expect(confirmations.listPending()).toHaveLength(1);
  if (action === "confirm") confirmations.execute(booking.id, booking.token);
  else confirmations.cancel(booking.id);
  const current = saved();
  const next = await runPlan(current.plan, current.state, rt().epoch);
  const msg = pendingCard(next);
  expect(msg.params.action).toBe("send_message");
  if (msg.params.action !== "send_message") throw new Error("Sai thẻ");
  expect(msg.params.body.includes("10:00")).toBe(action === "confirm");
  if (action === "cancel") expect(msg.params.body).toContain("lúc nào");
  const result = confirmations.execute(msg.id, msg.token);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.deny);
  expect(saved().state.steps.S10).toMatchObject({
    status: "done",
    output: { message_id: result.ref, audit_id: result.audit_id },
  });
  expect(count("sent_messages")).toBe(1);
});

test("S5 và S6 chạy song song: mỗi tool giả chờ tool kia bắt đầu", async () => {
  let slotsStarted!: () => void, draftStarted!: () => void;
  const slotSignal = new Promise<void>((r) => {
    slotsStarted = r;
  });
  const draftSignal = new Promise<void>((r) => {
    draftStarted = r;
  });
  const free = confirmations.freeSlots,
    get = listings.getListing;
  const { p, s } = begin();
  const events: string[] = [];
  let interceptedDraft = false;
  vi.spyOn(confirmations, "freeSlots").mockImplementation((...args) => {
    events.push("slots-start");
    slotsStarted();
    return draftSignal.then(() => {
      events.push("slots-finish");
      return free(...args);
    }) as unknown as string[];
  });
  vi.spyOn(listings, "getListing").mockImplementation((id) => {
    if (s.steps.S6.status === "running" && !interceptedDraft) {
      interceptedDraft = true;
      events.push("draft-start");
      draftStarted();
      return slotSignal.then(() => {
        events.push("draft-finish");
        return get(id);
      }) as unknown as listings.Listing;
    }
    return get(id);
  });
  await runPlan(p, s, rt().epoch);
  expect(events.slice(0, 2).sort()).toEqual(["draft-start", "slots-start"]);
  expect(events).toHaveLength(4);
  expect(s.steps.S5.status).toBe("done");
  expect(s.steps.S6.status).toBe("done");
}, 1500);

test("output từng bước hoàn tất đúng output_schema, kể cả S8 sau confirm", async () => {
  replaceHomes(homes([first]));
  const { p, s } = await start();
  const card = pendingCard(s);
  confirmations.execute(card.id, card.token);
  const current = saved();
  for (const step of p.subtasks) {
    expect(current.state.steps[step.id].status).toBe("done");
    expect(matchesSchema(current.state.steps[step.id].output, step.output_schema), step.id).toBe(true);
  }
  expect(JSON.stringify(current)).not.toContain("0900000123");
  expect(JSON.stringify(current)).not.toContain(card.token);
});

test("lỗi chấm điểm dùng fallback xếp giá tăng dần rồi tiếp tục lấy lịch", async () => {
  const ls = homes();
  ls[0].price_vnd = 11_000_000;
  ls[2].price_vnd = 8_000_000;
  replaceHomes(ls);
  vi.spyOn(ranking, "rank").mockImplementation(() => {
    throw new Error("Lỗi chấm điểm");
  });
  const { s } = await start();
  expect(s.steps.S4).toMatchObject({
    status: "done",
    output: {
      ranked: ["home-3", "home-2", "home-1"].map((id) =>
        expect.objectContaining({ id, reasons: ["Xếp theo giá tăng dần"] }),
      ),
    },
    note: "Hiện các căn khớp theo giá tăng dần",
  });
  expect(s.steps.S5.output).toMatchObject({ listing_id: "home-3" });
});

test("done_when sai → failed và note fallback; phụ thuộc skipped", async () => {
  const { p, s } = begin();
  p.subtasks[4].done_when.args.limit = 1;
  const next = await runPlan(p, s, rt().epoch);
  expect(next.steps.S4).toMatchObject({ status: "failed", note: p.subtasks[4].on_failure.fallback });
  for (const id of ["S5", "S6", "S7", "S8"]) expect(next.steps[id].status).toBe("skipped");
});

test.each(["tool", "check", "commit-tool"])("tên lạ hoặc cố gọi commit (%s) → failed, không ghi lịch", async (kind) => {
  const { p, s } = begin();
  if (kind === "check") p.subtasks[2].done_when.check = "unknown-check";
  else p.subtasks[2].allowed_tools = [kind === "tool" ? "unknown-tool" : "confirm.execute"];
  await runPlan(p, s, rt().epoch);
  expect(s.steps.S2.status).toBe("failed");
  expect(count("bookings")).toBe(0);
});

test("epoch đổi trong tool → StaleEpochError, không ghi vòng vừa chạy", async () => {
  const { p, s } = begin();
  const search = ranking.search;
  vi.spyOn(ranking, "search").mockImplementation((...args) => {
    rt().epoch++;
    return search(...args);
  });
  await expect(runPlan(p, s, rt().epoch)).rejects.toBeInstanceOf(StaleEpochError);
  expect(saved().state.steps.S2.status).toBe("pending");
  expect(confirmations.listPending()).toHaveLength(0);
});

test("epoch cũ bị từ chối trước start/resume/reopen/replan/close; không thay DB", async () => {
  const { s } = await start();
  const epoch = rt().epoch;
  rt().epoch++;
  const before = saved();
  const loaded = before;
  await expect(resumePlan("plan-test", { listing_id: "home-1", slot: first }, epoch)).rejects.toBeInstanceOf(
    StaleEpochError,
  );
  await expect(reopenSlots("plan-test", null, epoch)).rejects.toBeInstanceOf(StaleEpochError);
  await expect(replanInactive("plan-test", epoch)).rejects.toBeInstanceOf(StaleEpochError);
  expect(() => closePlan("plan-test", epoch)).toThrow(StaleEpochError);
  expect(() => startPlan(before.plan, understanding(), { turn: 4, ms: 0 }, epoch)).toThrow(StaleEpochError);
  expect(saved()).toEqual(loaded);
  expect(s.waiting?.input).toBe("slot");
});

test("kế hoạch phiên khác không được đọc hoặc resume", async () => {
  await start();
  newSession();
  expect(loadPlan("plan-test")).toBeNull();
  await expect(resumePlan("plan-test", { listing_id: "home-1", slot: first }, rt().epoch)).rejects.toThrow("phiên này");
});

test.each([0, 2])("round 1: giữ nguyên commit đã done khi tin hết hoạt động, replans=%s", async (replans) => {
  replaceHomes(homes([first]));
  const { s } = await start(understanding({ steps: [...understanding().steps, "send_message"] }));
  const booking = pendingCard(s);
  expect(confirmations.execute(booking.id, booking.token).ok).toBe(true);
  const current = saved();
  current.state.replans = replans;
  savePlan(current.plan, current.state, 3);
  const before = saved();
  const ls = homes([first]);
  ls[0].status = "inactive";
  expect(listings.importDataset({ listings: ls }, "append").ok).toBe(true);
  const next = await runPlan(before.plan, before.state, rt().epoch);
  expect(next.steps.S8).toEqual(before.state.steps.S8);
  expect(saved().state.steps.S8).toEqual(before.state.steps.S8);
  expect(next.steps.S8).toMatchObject({
    status: "done",
    output: { booking_id: expect.any(String), audit_id: expect.any(String) },
  });
  for (let i = 0; i <= 8; i++) expect(next.steps[`S${i}`]).toEqual(before.state.steps[`S${i}`]);
  expect(next.steps.S9.status).toBe("skipped");
  expect(next.steps.S10.status).toBe("skipped");
  expect(next.steps.S10.note).toMatch(/gửi tin.*dừng/i);
  expect(next.waiting).toBeNull();
  expect(confirmations.listPending()).toEqual([]);
  expect(count("bookings")).toBe(1);
  expect(count("sent_messages")).toBe(0);
});

test.each([
  { label: "một giờ trống, hủy booking mới", slots: [first], confirmBooking: false },
  { label: "nhiều giờ trống, xác nhận booking mới", slots: [first, second], confirmBooking: true },
])("round 2: reopenSlots chờ chọn giờ trước gửi tin: $label", async ({ slots, confirmBooking }) => {
  replaceHomes(homes(slots));
  const { s } = await start(
    understanding({
      steps: [...understanding().steps, "send_message"],
      when: { ...parseWhen("thứ 7 này", now)!, time: "10:00" },
    }),
  );
  const booking = pendingCard(s);
  confirmations.cancel(booking.id);
  const current = saved();
  const sending = await runPlan(current.plan, current.state, rt().epoch);
  const message = pendingCard(sending);
  expect(message.params.action).toBe("send_message");

  const reopened = await reopenSlots("plan-test", null, rt().epoch);
  expect(reopened.waiting).toEqual({
    step: "S7",
    input: "slot",
    options: slots.map((slot) => ({ listing_id: "home-1", slot })),
  });
  expect(saved().state.waiting).toEqual(reopened.waiting);
  expect(reopened.steps.S9.status).toBe("pending");
  expect(reopened.steps.S10.status).toBe("pending");
  expect(confirmations.listPending()).toEqual([]);
  expect(count("bookings")).toBe(0);
  expect(count("sent_messages")).toBe(0);

  const selectedSlot = slots.at(-1)!;
  const chosen = await resumePlan("plan-test", { listing_id: "home-1", slot: selectedSlot }, rt().epoch);
  const nextBooking = pendingCard(chosen);
  expect(nextBooking.params).toEqual({ action: "book_viewing", listing_id: "home-1", slot: selectedSlot });
  expect(confirmations.listPending()).toHaveLength(1);
  if (confirmBooking) expect(confirmations.execute(nextBooking.id, nextBooking.token).ok).toBe(true);
  else confirmations.cancel(nextBooking.id);

  const after = saved();
  const next = await runPlan(after.plan, after.state, rt().epoch);
  const pending = pendingCard(next);
  expect(pending.params.action).toBe("send_message");
  if (pending.params.action !== "send_message") throw new Error("Sai loại thẻ");
  if (confirmBooking) expect(pending.params.body).toContain(selectedSlot.slice(11, 16));
  else expect(pending.params.body).toContain("lúc nào");
  expect(confirmations.execute(pending.id, pending.token).ok).toBe(true);
  expect(saved().state.steps.S10.status).toBe("done");
  expect(count("sent_messages")).toBe(1);
  expect(count("bookings")).toBe(confirmBooking ? 1 : 0);
});

test("round 2: hết số lần replan giữ nguyên mọi bước đã done", async () => {
  await start();
  const before = saved();
  before.state.replans = before.plan.max_replans;
  savePlan(before.plan, before.state, 3);
  const done = Object.entries(before.state.steps).filter(([, step]) => step.status === "done");
  expect(done.length).toBeGreaterThan(2);
  const next = await replanInactive("plan-test", rt().epoch);
  for (const [id, step] of done) {
    expect(next.steps[id], id).toEqual(step);
    expect(saved().state.steps[id], id).toEqual(step);
  }
  expect(next.waiting).toBeNull();
  expect(next.steps.S7.status).toBe("skipped");
  expect(next.steps.S8.status).toBe("skipped");
  expect(next.steps.S7.note).toContain("hết số lần");
});

test("round 1: reopenSlots sau booking done không đổi plan hoặc sinh lịch thứ hai", async () => {
  replaceHomes(homes([first]));
  const { s } = await start();
  const booking = pendingCard(s);
  expect(confirmations.execute(booking.id, booking.token).ok).toBe(true);
  const before = saved();
  const audits = db().prepare("SELECT * FROM audit").all();
  const next = await reopenSlots("plan-test", parseWhen("chủ nhật này", now), rt().epoch);
  expect(next).toEqual(before.state);
  expect(saved()).toEqual(before);
  expect(db().prepare("SELECT * FROM audit").all()).toEqual(audits);
  await runPlan(before.plan, next, rt().epoch);
  expect(confirmations.listPending()).toEqual([]);
  expect(count("bookings")).toBe(1);
});

test("round 1: giờ vừa bị lấy khi propose → đọc lịch mới và chờ lựa chọn mới", async () => {
  await start();
  const original = confirmations.propose;
  vi.spyOn(confirmations, "propose").mockImplementationOnce(() => {
    const taken = original({ action: "book_viewing", listing_id: "home-1", slot: first }, null);
    if ("deny" in taken) throw new Error(taken.deny);
    expect(confirmations.execute(taken.id, taken.token).ok).toBe(true);
    return { deny: "slot_unavailable" };
  });
  const next = await resumePlan("plan-test", { listing_id: "home-1", slot: first }, rt().epoch);
  expect(next.waiting).toEqual({ step: "S7", input: "slot", options: [{ listing_id: "home-1", slot: second }] });
  expect(next.steps.S7.status).toBe("waiting_user");
  expect(next.steps.S8.status).toBe("pending");
  expect(next.replans).toBe(0);
  expect(confirmations.listPending()).toEqual([]);
  const resumed = await resumePlan("plan-test", { listing_id: "home-1", slot: second }, rt().epoch);
  expect(pendingCard(resumed).params).toMatchObject({ listing_id: "home-1", slot: second });
});

test("round 1: mọi căn hết lịch → kết thúc bước đặt lịch, ghi rõ lý do, không chờ rỗng", async () => {
  replaceHomes(homes([]));
  const { s } = await start();
  expect(s.waiting).toBeNull();
  expect(s.steps.S7.status).toBe("skipped");
  expect(s.steps.S8.status).toBe("skipped");
  expect(s.steps.S7.note).toMatch(/không.*khung giờ/i);
  expect(confirmations.listPending()).toEqual([]);
  expect(count("bookings")).toBe(0);
});

test("round 1: goal và địa điểm sau đổi ngân sách lấy từ brief hợp nhất, chỉ áp ops mới", async () => {
  const initial = await start();
  closePlan("plan-test", rt().epoch);
  const update = understanding({
    ops: [{ op: "replace", key: "budget_max", value: 14_000_000, quote: "nâng lên 14 triệu", inferred: false }],
    steps: ["search"],
    when: null,
  });
  const merged = mergeRequest(initial.s.request, update);
  const { p, s } = begin(merged, "criteria-replan", 1);
  expect(p.goal).toContain("Khu thử");
  expect(p.goal).toContain("Điểm thử");
  expect(p.subtasks[3].goal).toContain("Điểm thử");
  await runPlan(p, s, rt().epoch);
  expect((s.steps.S0.output as { ops: unknown[] }).ops).toEqual(update.ops);
  expect((s.steps.S1.output as { brief: ReturnType<typeof loadBrief> }).brief.budget_max.value).toBe(14_000_000);
});

test.each(["slot", "listing"])("round 1: edit thay %s cập nhật nháp cùng thẻ trong plan", async (change) => {
  await start();
  const s = await resumePlan("plan-test", { listing_id: "home-1", slot: first }, rt().epoch);
  const booking = pendingCard(s);
  const params: confirmations.Commit = {
    action: "book_viewing",
    listing_id: change === "listing" ? "home-2" : "home-1",
    slot: second,
  };
  const edited = confirmations.edit(booking.id, booking.token, params);
  expect(edited).not.toHaveProperty("deny");
  const draft = saved().state.steps.S6.output as { listing_id: string; draft: string };
  expect(draft.listing_id).toBe(params.listing_id);
  expect(draft.draft).toContain(change === "listing" ? '"Căn thử 2"' : '"Căn thử 1"');
  expect(draft.draft).toContain("15:00");
  expect(draft.draft).not.toContain("10:00");
  if (change === "listing") expect(draft.draft).not.toContain('"Căn thử 1"');
});
