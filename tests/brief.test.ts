import { beforeEach, expect, test } from "vitest";
import {
  applyOps,
  clearBrief,
  effectiveBudget,
  loadBrief,
  saveBrief,
  type Brief,
  type Key,
  type Op,
  type Values,
} from "@/lib/brief";
import { db } from "@/lib/db";

const ctx = { now: "2026-10-01T09:00:00+07:00", session: "session-a", turn: 1, kind: "chat" as const };
const set = (key: Key, value: Values[Key], inferred = false): Op => ({
  op: "set",
  key,
  value,
  quote: "trích dẫn",
  inferred,
});
const empty = () => loadBrief("empty", ctx.now);
const withBudget = () => applyOps(empty(), [set("budget_max", 12_000_000)], ctx).brief;
const atDay = (day: number) =>
  `${new Date(Date.parse(ctx.now) + day * 86_400_000).toISOString().slice(0, 10)}T09:00:00+07:00`;
beforeEach(() => {
  db().exec("DELETE FROM brief");
});

test("missing: nói rõ → confirmed; áng chừng → inferred", () => {
  const result = applyOps(empty(), [set("areas", ["Bình Thạnh"]), set("budget_max", 12_000_000, true)], ctx);
  expect(result.brief.areas).toEqual({
    key: "areas",
    value: ["Bình Thạnh"],
    status: "confirmed",
    source: { kind: "chat", session: ctx.session, turn: 1, quote: "trích dẫn" },
    updated_at: ctx.now,
    confirmed_at: ctx.now,
    conflict: null,
  });
  expect(result.brief.budget_max).toMatchObject({ status: "inferred", confirmed_at: null });
});

test.each(["chat", "manual"] as const)("inferred: nói lại rõ hoặc đồng ý/sửa tay (%s) → confirmed", (kind) => {
  const b = applyOps(empty(), [set("pets", "cat", true)], ctx).brief;
  const next = { ...ctx, kind, turn: 2, now: atDay(1) };
  expect(applyOps(b, [set("pets", "cat", kind === "manual")], next).brief.pets).toMatchObject({
    status: "confirmed",
    confirmed_at: next.now,
    source: { kind, turn: 2 },
  });
});

test("inferred không tự lên dù đọc lại sau 60 ngày hoặc dùng nhiều lần", () => {
  const b = applyOps(empty(), [set("budget_max", 12_000_000, true)], ctx).brief;
  saveBrief("a", b);
  for (const day of [1, 30, 60]) expect(loadBrief("a", atDay(day)).budget_max).toEqual(b.budget_max);
});

test("confirmed: đúng 30 ngày giữ nguyên, 31 ngày thành stale từ confirmed_at", () => {
  const b = applyOps(empty(), [set("areas", ["Bình Thạnh"])], ctx).brief;
  b.areas.updated_at = atDay(20);
  saveBrief("a", b);
  expect(loadBrief("a", atDay(30)).areas.status).toBe("confirmed");
  expect(loadBrief("a", atDay(31)).areas.status).toBe("stale");
  const stored = db().prepare("SELECT json FROM brief WHERE user_id = ? AND key = ?").get("a", "areas") as {
    json: string;
  };
  expect(JSON.parse(stored.json).status).toBe("confirmed");
  saveBrief("a", loadBrief("a", atDay(31)));
  expect(loadBrief("a", atDay(30)).areas.status).toBe("confirmed");
});

test("set khác giá trị đã chốt → giữ cũ, ghi mâu thuẫn", () => {
  const b = withBudget();
  const r = applyOps(b, [set("budget_max", 14_000_000)], { ...ctx, turn: 2 });
  expect(r.brief.budget_max).toMatchObject({
    value: 12_000_000,
    status: "confirmed",
    conflict: { value: 14_000_000, quote: "trích dẫn" },
    confirmed_at: ctx.now,
    source: b.budget_max.source,
  });
  expect(r.conflicts).toEqual(["budget_max"]);
  expect(effectiveBudget(r.brief)).toBe(12_000_000);
  expect(effectiveBudget(applyOps(b, [set("budget_max", 10_000_000)], ctx).brief)).toBe(10_000_000);
});

test("replace → giá trị mới, có changes cũ và mới, xóa mâu thuẫn", () => {
  const b = applyOps(withBudget(), [set("budget_max", 14_000_000)], ctx).brief;
  const r = applyOps(b, [{ ...set("budget_max", 14_000_000), op: "replace" }], { ...ctx, now: atDay(2) });
  expect(r.brief.budget_max).toMatchObject({
    value: 14_000_000,
    status: "confirmed",
    conflict: null,
    confirmed_at: atDay(2),
  });
  expect(r.changes).toEqual([{ key: "budget_max", from: 12_000_000, to: 14_000_000 }]);
  expect(r.conflicts).toEqual([]);
});

test("set khác giá trị stale → thay luôn, có changes; đồng ý lại → confirmed", () => {
  saveBrief("a", withBudget());
  const b = loadBrief("a", atDay(31));
  const r = applyOps(b, [set("budget_max", 13_000_000)], { ...ctx, now: atDay(31) });
  expect(r.brief.budget_max).toMatchObject({ status: "confirmed", value: 13_000_000, confirmed_at: atDay(31) });
  expect(r.changes).toEqual([{ key: "budget_max", from: 12_000_000, to: 13_000_000 }]);
  expect(applyOps(b, [set("budget_max", 12_000_000)], { ...ctx, now: atDay(31) }).brief.budget_max.status).toBe(
    "confirmed",
  );
});

test.each(["confirmed", "inferred", "stale", "missing"] as const)(
  "clear từ %s → missing, xóa cả mâu thuẫn",
  (status) => {
    const b = withBudget();
    b.budget_max.status = status;
    b.budget_max.conflict = { value: 14_000_000, quote: "14 triệu" };
    const r = applyOps(b, [{ op: "clear", key: "budget_max", quote: "bỏ ngân sách", inferred: false }], ctx);
    expect(r.brief.budget_max).toEqual({
      key: "budget_max",
      value: null,
      status: "missing",
      conflict: null,
      source: { kind: "chat", session: ctx.session, turn: 1, quote: "bỏ ngân sách" },
      updated_at: ctx.now,
      confirmed_at: null,
    });
    expect(r.conflicts).toEqual([]);
    expect(effectiveBudget(r.brief)).toBeNull();
  },
);

test("hai set areas trong một lượt → gộp, không phải mâu thuẫn", () => {
  const r = applyOps(
    empty(),
    [set("areas", ["Bình Thạnh"]), set("pets", "cat"), set("areas", ["Phú Nhuận", "Bình Thạnh"])],
    ctx,
  );
  expect(r.brief.areas.value).toEqual(["Bình Thạnh", "Phú Nhuận"]);
  expect(r.conflicts).toEqual([]);
});

test("gộp hai set areas trước khi so với khu vực đã chốt", () => {
  const b = applyOps(empty(), [set("areas", ["Gò Vấp"])], ctx).brief;
  const r = applyOps(b, [set("areas", ["Bình Thạnh"]), set("areas", ["Phú Nhuận"])], ctx);
  expect(r.brief.areas).toMatchObject({ value: ["Gò Vấp"], conflict: { value: ["Bình Thạnh", "Phú Nhuận"] } });
});

test("add areas giữ khu cũ và không lặp; replace/clear không gộp set trước đó", () => {
  const b = applyOps(empty(), [set("areas", ["Bình Thạnh"])], ctx).brief;
  expect(applyOps(b, [{ ...set("areas", ["Phú Nhuận", "Bình Thạnh"]), op: "add" }], ctx).brief.areas).toMatchObject({
    value: ["Bình Thạnh", "Phú Nhuận"],
    conflict: null,
  });
  expect(
    applyOps(b, [set("areas", ["Gò Vấp"]), { ...set("areas", ["Thủ Đức"]), op: "replace" }], ctx).brief.areas.value,
  ).toEqual(["Thủ Đức"]);
  expect(() => applyOps(b, [{ ...set("pets", "cat"), op: "add" }], ctx)).toThrow();
});

test.each([false, true])("budget_min lớn hơn budget_max → mâu thuẫn ở budget_min (đảo thứ tự: %s)", (reverse) => {
  const ops = [set("budget_min", 15_000_000), set("budget_max", 12_000_000)];
  const r = applyOps(empty(), reverse ? ops.reverse() : ops, ctx);
  expect(r.conflicts).toEqual(["budget_min"]);
  expect(r.brief.budget_min.conflict).toEqual({ value: 15_000_000, quote: "trích dẫn" });
});

test("khoảng giá hợp lệ được áp cùng lúc; sửa lại thì hết mâu thuẫn khoảng giá", () => {
  const b = applyOps(empty(), [set("budget_min", 15_000_000), set("budget_max", 12_000_000)], ctx).brief;
  const r = applyOps(b, [{ ...set("budget_min", 8_000_000), op: "replace" }], ctx);
  expect(r.brief.budget_min.value).toBe(8_000_000);
  expect(r.conflicts).toEqual([]);
});

test("sửa tay luôn thành confirmed và xóa mâu thuẫn", () => {
  const b = applyOps(withBudget(), [set("budget_max", 14_000_000)], ctx).brief;
  const r = applyOps(b, [set("budget_max", 14_000_000, true)], { ...ctx, kind: "manual" });
  expect(r.brief.budget_max).toMatchObject({
    value: 14_000_000,
    status: "confirmed",
    conflict: null,
    source: { kind: "manual" },
  });
});

test("so sánh object theo giá trị và không hạ confirmed thành inferred", () => {
  const b = applyOps(empty(), [set("bedrooms", { op: "gte", n: 2 })], ctx).brief;
  const r = applyOps(b, [set("bedrooms", { n: 2, op: "gte" }, true)], ctx);
  expect(r.brief.bedrooms.status).toBe("confirmed");
  expect(r.conflicts).toEqual([]);
  expect(r.changes).toEqual([]);
});

test("applyOps thuần: không sửa đầu vào, ops hoặc chia sẻ object đầu ra", () => {
  const b = withBudget();
  const ops = [set("areas", ["Gò Vấp"]), set("budget_max", 14_000_000)];
  const before = structuredClone({ b, ops });
  const r = applyOps(b, ops, ctx);
  expect({ b, ops }).toEqual(before);
  expect(applyOps(b, ops, ctx)).toEqual(r);
  (r.brief.areas.value as string[]).push("Thủ Đức");
  r.brief.budget_max.conflict!.value = 1;
  expect({ b, ops }).toEqual(before);
});

test("lưu/đọc đủ bảy tiêu chí, tách người dùng, clear chỉ xóa đúng người", () => {
  const b: Brief = applyOps(
    withBudget(),
    [
      set("areas", ["Gò Vấp"]),
      set("bedrooms", { op: "eq", n: 2 }),
      set("pets", "both"),
      set("commute_to", { place_id: null, label: "Văn phòng" }),
      set("min_size", 45),
      set("budget_min", 8_000_000),
    ],
    ctx,
  ).brief;
  saveBrief("a", b);
  saveBrief("b", b);
  expect(loadBrief("a", ctx.now)).toEqual(b);
  const loaded = loadBrief("a", ctx.now);
  loaded.pets.value = "dog";
  expect(loadBrief("a", ctx.now)).toEqual(b);
  clearBrief("a");
  expect(loadBrief("a", ctx.now)).toEqual(empty());
  expect(loadBrief("b", ctx.now)).toEqual(b);
  expect(Object.keys(empty())).toHaveLength(7);
});

test("inferred nhận giá trị mới; replace áng chừng vẫn là inferred", () => {
  const b = applyOps(empty(), [set("budget_max", 12_000_000, true)], ctx).brief;
  expect(applyOps(b, [set("budget_max", 11_000_000)], ctx).brief.budget_max).toMatchObject({
    value: 11_000_000,
    status: "confirmed",
    conflict: null,
  });
  expect(
    applyOps(withBudget(), [{ ...set("budget_max", 11_000_000, true), op: "replace" }], ctx).brief.budget_max,
  ).toMatchObject({ value: 11_000_000, status: "inferred", confirmed_at: null });
});

test("chọn lại giá trị cũ giải quyết mâu thuẫn và cập nhật nguồn xác nhận", () => {
  const b = applyOps(withBudget(), [set("budget_max", 14_000_000)], ctx).brief;
  const r = applyOps(b, [set("budget_max", 12_000_000)], { ...ctx, now: atDay(1), turn: 2 });
  expect(r.brief.budget_max).toMatchObject({ conflict: null, confirmed_at: atDay(1), source: { turn: 2 } });
  expect(r.conflicts).toEqual([]);
});

test("mâu thuẫn khoảng giá theo mức trần hiệu lực, giải quyết khi tăng hoặc xóa trần", () => {
  const b = applyOps(withBudget(), [set("budget_min", 11_000_000)], ctx).brief;
  const r = applyOps(b, [set("budget_max", 10_000_000)], ctx);
  expect(r.conflicts).toEqual(["budget_max", "budget_min"]);
  expect(applyOps(r.brief, [{ ...set("budget_max", 13_000_000), op: "replace" }], ctx).conflicts).toEqual([]);
  expect(
    applyOps(r.brief, [{ key: "budget_max", op: "clear", quote: "bỏ trần", inferred: false }], ctx).conflicts,
  ).toEqual([]);
});

test("không có thao tác giữ nguyên brief; mâu thuẫn được liệt kê duy nhất", () => {
  const b = applyOps(withBudget(), [set("budget_max", 14_000_000)], ctx).brief;
  expect(applyOps(b, [], ctx)).toEqual({ brief: b, changes: [], conflicts: ["budget_max"] });
  expect(applyOps(b, [set("budget_max", 13_000_000), set("budget_max", 15_000_000)], ctx).conflicts).toEqual([
    "budget_max",
  ]);
});

test("hai replace areas trong một lượt gộp các khu vực mới", () => {
  const b = applyOps(empty(), [set("areas", ["A", "B"])], ctx).brief;
  const r = applyOps(
    b,
    [
      { ...set("areas", ["C"]), op: "replace" },
      { ...set("areas", ["D"]), op: "replace" },
    ],
    ctx,
  );
  expect(r.brief.areas.value).toEqual(["C", "D"]);
  expect(r.conflicts).toEqual([]);
  expect(r.changes).toEqual([{ key: "areas", from: ["A", "B"], to: ["C", "D"] }]);
});

test("set cùng khu vực theo thứ tự khác không tạo mâu thuẫn hoặc changes", () => {
  const b = applyOps(empty(), [set("areas", ["A", "B"])], ctx).brief;
  const r = applyOps(b, [set("areas", ["B", "A"])], ctx);
  expect(r.brief.areas).toMatchObject({ status: "confirmed", conflict: null });
  expect(new Set(r.brief.areas.value as string[])).toEqual(new Set(["A", "B"]));
  expect(r.conflicts).toEqual([]);
  expect(r.changes).toEqual([]);
});

test("nhắc lại áng chừng cùng giá trị stale giữ trạng thái và ngày xác nhận cũ", () => {
  saveBrief("a", withBudget());
  const b = loadBrief("a", atDay(31));
  const r = applyOps(b, [set("budget_max", 12_000_000, true)], { ...ctx, now: atDay(31), turn: 2 });
  expect(r.brief.budget_max).toEqual(b.budget_max);
  expect(r.brief.budget_max).toMatchObject({ status: "stale", confirmed_at: ctx.now });
  expect(r.changes).toEqual([]);
  expect(r.conflicts).toEqual([]);
});
