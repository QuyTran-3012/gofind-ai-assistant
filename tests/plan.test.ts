import { describe, expect, test } from "vitest";
import samplePlan from "./fixtures/sample-plan.json";
import { buildPlan, mergeRequest, newBudget, validatePlan, type Plan } from "@/lib/plan";
import { parseWhen } from "@/lib/dates";
import type { Understanding } from "@/lib/extract";

const now = "2026-12-17T09:00:00+07:00";
const ctx = { planId: "PLAN-SAMPLE", taskId: "T1", now, listingId: null };
const u: Understanding = {
  source: "model",
  ref: null,
  unclear: [],
  when: parseWhen("thứ 7 này", now),
  ops: [
    {
      op: "set",
      key: "areas",
      value: ["Bình Thạnh", "Phú Nhuận"],
      quote: "Bình Thạnh hoặc Phú Nhuận",
      inferred: false,
    },
    { op: "set", key: "budget_max", value: 12_000_000, quote: "tối đa 12 triệu", inferred: false },
    { op: "set", key: "commute_to", value: { place_id: null, label: "quận 1" }, quote: "quận 1", inferred: false },
  ],
  steps: ["search", "compare", "distance", "slots", "draft_message", "book_viewing"],
};

test("kế hoạch sinh cho câu mẫu trùng sample-plan.json", () => {
  expect(buildPlan(u, ctx)).toEqual(samplePlan);
  expect(validatePlan(buildPlan(u, ctx))).toEqual([]);
});

test("đổi khu vực, ngày, địa điểm → goal và tham số đổi theo", () => {
  const changed: Understanding = {
    ...u,
    when: parseWhen("ngày mai lúc 3h chiều", now),
    ops: [
      { op: "set", key: "areas", value: ["Gò Vấp"], quote: "Gò Vấp", inferred: false },
      {
        op: "set",
        key: "commute_to",
        value: { place_id: "airport", label: "sân bay" },
        quote: "sân bay",
        inferred: false,
      },
    ],
  };
  const plan = buildPlan(changed, { ...ctx, listingId: "another-home" });
  expect(plan.goal).toContain("Gò Vấp");
  expect(plan.goal).toContain("sân bay");
  expect(plan.goal).toContain("2026-12-18");
  expect(plan.goal).not.toContain("Bình Thạnh");
  expect(plan.subtasks[5].inputs).toMatchObject({ listing_id: "another-home", from: "2026-12-18", to: "2026-12-18" });
  expect(plan.subtasks[7].waits_for?.preferred_time).toBe("15:00");
  expect(validatePlan(plan)).toEqual([]);
});

describe("validatePlan", () => {
  test.each([
    [
      "vòng lặp",
      (p: Plan) => {
        p.subtasks[0].depends_on = ["S8"];
      },
    ],
    [
      "thiếu trường",
      (p: Plan) => {
        delete (p.subtasks[5] as Partial<Plan["subtasks"][number]>).inputs;
      },
    ],
    [
      "tham chiếu không thuộc phụ thuộc",
      (p: Plan) => {
        p.subtasks[1].inputs.ops = "$S6.draft";
      },
    ],
    [
      "tổng ngân sách lệch",
      (p: Plan) => {
        p.budget.input_tokens++;
      },
    ],
    [
      "trùng id",
      (p: Plan) => {
        p.subtasks[2].id = "S1";
      },
    ],
    [
      "thiếu phụ thuộc",
      (p: Plan) => {
        p.subtasks[4].depends_on.push("S99");
      },
    ],
  ] as const)("bắt %s", (_, mutate) => {
    const p = buildPlan(u, ctx);
    mutate(p);
    expect(validatePlan(p).length).toBeGreaterThan(0);
  });
});

test("chỉ tìm kiếm → kế hoạch dừng ở bước xếp hạng, không có bước cam kết", () => {
  const p = buildPlan({ ...u, steps: ["search"], ops: u.ops.filter((op) => op.key !== "commute_to") }, ctx);
  expect(p.subtasks.map((s) => s.allowed_tools)).toEqual([
    [],
    ["brief.apply"],
    ["listings.search"],
    ["listings.get", "rank.score"],
  ]);
  expect(p.subtasks.map((s) => s.id)).toEqual(["S0", "S1", "S2", "S3"]);
  expect(validatePlan(p)).toEqual([]);
});

test("S0 do luật xử lý → agent code, ngân sách 0; newBudget luôn trả ngân sách riêng", () => {
  const p = buildPlan({ ...u, source: "rules" }, ctx);
  expect(p.subtasks[0]).toMatchObject({ agent: "code", budget: { input_tokens: 0, output_tokens: 0, model_calls: 0 } });
  expect(p.budget.total_tokens).toBe(0);
  const a = newBudget();
  a.input_left = 0;
  expect(newBudget()).toEqual({ total: 2500, input_left: 1600, output_left: 900, calls_left: 4 });
});

test("mergeRequest giữ bước, ngày cũ; chỉ dùng ops câu mới; when mới thắng", () => {
  const fresh: Understanding = {
    source: "rules",
    ops: [{ op: "replace", key: "budget_max", value: 14_000_000, quote: "nâng lên 14 triệu", inferred: false }],
    steps: ["search"],
    when: null,
    unclear: [],
    ref: null,
  };
  const merged = mergeRequest({ steps: u.steps, when: u.when }, fresh);
  expect(merged.ops).toEqual(fresh.ops);
  expect(merged.steps).toEqual(u.steps);
  expect(merged.when).toEqual(u.when);
  const when = parseWhen("cuối tuần", now);
  expect(mergeRequest({ steps: u.steps, when: u.when }, { ...fresh, when }).when).toEqual(when);
});

test.each(["cuối tuần", "", "31/2", "16/12/2026"])("khoảng ngày: %s", (phrase) => {
  const p = buildPlan({ ...u, when: parseWhen(phrase, now) }, ctx);
  expect(p.subtasks[5].inputs).toMatchObject(
    phrase === "cuối tuần" ? { from: "2026-12-19", to: "2026-12-20" } : { from: "2026-12-17", to: "2026-12-23" },
  );
});

test("vừa đặt lịch vừa gửi tin: cặp gửi tin độc lập cam kết đặt lịch; đánh số liên tục", () => {
  const p = buildPlan({ ...u, steps: [...u.steps, "send_message"] }, ctx);
  expect(p.subtasks).toHaveLength(11);
  expect(p.subtasks[9].depends_on).toEqual(["S6"]);
  expect(p.subtasks[10].output_schema.required).toEqual(["message_id", "audit_id"]);
  expect(p.subtasks[9].waits_for).toBeUndefined();
  expect(validatePlan(p)).toEqual([]);
});

test("chỉ gửi tin cũng thêm tìm kiếm, xếp hạng, nháp và cổng xác nhận", () => {
  const p = buildPlan({ ...u, steps: ["send_message"] }, ctx);
  expect(p.subtasks.filter((s) => s.needs_confirmation)).toHaveLength(1);
  expect(p.subtasks.some((s) => s.allowed_tools.includes("message.renderTemplate"))).toBe(true);
  expect(validatePlan(p)).toEqual([]);
});
