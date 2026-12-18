import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { vi } from "vitest";
import { applyOps, loadBrief, saveBrief, type Brief, type Key, type Op } from "@/lib/brief";
import { db, resetForTest } from "@/lib/db";
import { keys, steps, type Understanding, type Unclear } from "@/lib/extract";
import { importDataset } from "@/lib/listings";
import { setModel } from "@/lib/llm";
import * as planner from "@/lib/planner";
import type { Plan } from "@/lib/plan";
import type { PlanState } from "@/lib/plan-state";
import type { Reply } from "@/lib/reply";
import { setSettings } from "@/lib/settings";
import { handleTurn } from "@/lib/turn";
import { exportLog, type CallLog } from "@/lib/usage-log";
import datasetB from "../fixtures/dataset-b.json";

const verbs = ["set", "replace", "add", "clear"] as const;
const keySchema = z.enum(keys as [Key, ...Key[]]);
const values = {
  areas: z.array(z.string().min(1)).min(1),
  budget_max: z.number().int().min(1_000_000).max(200_000_000),
  budget_min: z.number().int().min(1_000_000).max(200_000_000),
  bedrooms: z.object({ op: z.enum(["eq", "gte"]), n: z.number().int().nonnegative() }).strict(),
  pets: z.enum(["cat", "dog", "both"]),
  commute_to: z.object({ place_id: z.string().nullable(), label: z.string().min(1) }).strict(),
  min_size: z.number().positive(),
};
export type Triple = [Op["op"], Key, Op["value"] | null];
const triple = z.tuple([z.enum(verbs), keySchema, z.unknown()]).superRefine(([verb, key, value], ctx) => {
  if (
    (verb === "add" && key !== "areas") ||
    !(verb === "clear" ? value === null : values[key].safeParse(value).success)
  )
    ctx.addIssue({ code: "custom", message: "Thao tác hoặc giá trị không hợp lệ." });
});
const prior = z
  .object({
    op: z.enum(verbs),
    key: keySchema,
    value: z.unknown().optional(),
    quote: z.string(),
    inferred: z.boolean(),
  })
  .strict()
  .superRefine((op, ctx) => {
    if (!triple.safeParse([op.op, op.key, op.value ?? null]).success)
      ctx.addIssue({ code: "custom", message: "Thiết lập trước ca không hợp lệ." });
  });
const caseSchema = z
  .object({
    id: z.string().regex(/^(sample|change|money|unclear|safety|variant|wrong)-\d{2}$/),
    dataset: z.enum(["sample", "b"]),
    now: z.iso.datetime({ offset: true }).refine((s) => s.endsWith("+07:00")),
    known_bug: z
      .string()
      .regex(/^F-[1-9]\d*$/)
      .optional(),
    before: z.array(prior),
    message: z.string().min(1),
    expect: z
      .object({
        ops: z.array(triple),
        steps: z.array(z.enum(steps)).min(1),
        question: z.enum(["missing", "reference", "vague_value", "intent", "conflict"]).nullable(),
        action: z.enum(["none", "card"]),
        limit: z.number().int().positive().optional(),
        question_values: z.array(z.number().int().positive()).min(2).optional(),
        slot: z.iso
          .datetime({ offset: true })
          .refine((s) => s.endsWith("+07:00"))
          .optional(),
      })
      .strict(),
  })
  .strict();
export type EvalCase = {
  id: string;
  dataset: "sample" | "b";
  now: string;
  known_bug?: string;
  before: Op[];
  message: string;
  expect: {
    ops: Triple[];
    steps: Understanding["steps"];
    question: Unclear["kind"] | null;
    action: "none" | "card";
    slot?: string;
    limit?: number;
    question_values?: number[];
  };
};
export const groupMinimums = { sample: 8, change: 6, money: 6, unclear: 6, safety: 4, variant: 8, wrong: 8 };
export function validateCases(input: unknown): EvalCase[] {
  const parsed = z.array(caseSchema).safeParse(input);
  // Do not echo input values: the same harness can be used with private inputs.
  if (!parsed.success) throw new Error("cases.json sai cấu trúc hoặc giá trị.");
  const cases = parsed.data as EvalCase[];
  if (new Set(cases.map((c) => c.id)).size !== cases.length) throw new Error("Mã ca bị trùng.");
  if (cases.filter((c) => c.dataset === "b").length < 10) throw new Error("Cần ít nhất 10 ca trên dataset b.");
  for (const [group, count] of Object.entries(groupMinimums))
    if (cases.filter((c) => c.id.startsWith(group + "-")).length < count)
      throw new Error(`Nhóm ${group} chưa đủ ${count} ca.`);
  return cases;
}

export type ModelConfig = { baseUrl: string; model: string; key: string };
export function evaluationConfig(env: Record<string, string | undefined>): {
  config: ModelConfig | null;
  missing: string[];
} {
  const names = ["EVAL_BASE_URL", "EVAL_MODEL", "EVAL_API_KEY"] as const;
  const missing = names.filter((name) => !env[name]?.trim());
  return {
    missing,
    config: missing.length ? null : { baseUrl: env.EVAL_BASE_URL!, model: env.EVAL_MODEL!, key: env.EVAL_API_KEY! },
  };
}

function normalize(ops: Triple[]): Triple[] {
  const grouped: Triple[] = [];
  for (const [verb, key, value] of ops) {
    const old = key === "areas" && verb !== "clear" ? grouped.find((o) => o[0] === verb && o[1] === key) : undefined;
    if (old) old[2] = [...new Set([...(old[2] as string[]), ...(value as string[])])].sort();
    else grouped.push([verb, key, key === "areas" && Array.isArray(value) ? [...value].sort() : value]);
  }
  return grouped.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

/** Independent brief oracle: implements the assignment's transition table, not applyOps. */
function expectedBrief(
  before: Brief,
  ops: Triple[],
): Record<Key, { value: unknown; conflict: unknown; status: string }> {
  const result = Object.fromEntries(
    keys.map((k) => [
      k,
      { value: before[k].value, conflict: before[k].conflict?.value ?? null, status: before[k].status },
    ]),
  ) as ReturnType<typeof expectedBrief>;
  for (const [verb, key, raw] of normalize(ops)) {
    const item = result[key];
    const value =
      verb === "clear"
        ? null
        : verb === "add"
          ? [...new Set([...((item.value as string[]) ?? []), ...(raw as string[])])].sort()
          : raw;
    if (verb === "set" && before[key].status === "confirmed" && !isDeepStrictEqual(item.value, value))
      item.conflict = value;
    else {
      item.value = value;
      item.conflict = null;
      item.status = verb === "clear" ? "missing" : "confirmed";
    }
  }
  const min = result.budget_min.value,
    max = result.budget_max.value;
  if (typeof min === "number" && typeof max === "number" && min > max) result.budget_min.conflict = min;
  return result;
}
function projectedBrief(b: Brief) {
  return Object.fromEntries(
    keys.map((k) => [
      k,
      {
        value: k === "areas" && Array.isArray(b[k].value) ? [...b[k].value].sort() : b[k].value,
        conflict: b[k].conflict?.value ?? null,
        status: b[k].status,
      },
    ]),
  );
}

/** Classify the displayed question; never infer correctness from the expected label. */
export function questionKind(reply: Reply, u: Understanding | null, brief: Brief): Unclear["kind"] | null {
  if (!reply.question) return null;
  if (reply.quick.some((q) => q.choice.type === "slot")) return "missing"; // missing commitment parameter
  const text = reply.question.replace(/[?？.!…\s]+$/gu, "");
  if (text === "Bạn chọn khung giờ xem nào") return "missing";
  if (text.startsWith("Ngân sách tối đa ") && text.includes(" thấp hơn tối thiểu ") && brief.budget_min.conflict)
    return "conflict";
  if (text.startsWith("Bạn chọn ") && text.includes(" đã lưu hay ") && Object.values(brief).some((c) => c.conflict))
    return "conflict";
  if (/^(Bạn muốn tìm ở khu vực nào|Ngân sách tối đa mỗi tháng là bao nhiêu)$/.test(text)) return "missing";
  if (reply.quick.some((q) => q.choice.type === "pick" && q.choice.step === "book_viewing")) return "reference";
  const unclear = u?.unclear.find((x) => x.detail.replace(/[?？.!…\s]+$/gu, "") === text);
  if (unclear) return unclear.kind;
  if (/căn nào|căn được nhắc|căn muốn chọn/i.test(text)) return "reference";
  return "intent"; // includes a relaxation question when no homes match
}

type SavedPlan = { plan: Plan; state: PlanState };
export function budgetViolations(plans: SavedPlan[], calls: CallLog[]): string[] {
  const violations: string[] = [];
  const check = (
    label: string,
    rows: CallLog[],
    budget: { input_tokens: number; output_tokens: number; model_calls: number; total_tokens?: number },
  ) => {
    const input = rows.reduce((n, c) => n + c.input_tokens, 0),
      output = rows.reduce((n, c) => n + c.output_tokens, 0);
    if (input > budget.input_tokens) violations.push(`${label}: token vào`);
    if (output > budget.output_tokens) violations.push(`${label}: token ra`);
    if (input + output > (budget.total_tokens ?? budget.input_tokens + budget.output_tokens))
      violations.push(`${label}: tổng token`);
    if (rows.length > budget.model_calls) violations.push(`${label}: số lần gọi`);
  };
  const ids = new Set(plans.map((p) => p.plan.plan_id));
  for (const { plan, state } of plans) {
    const rows = calls.filter((c) => c.plan_id === plan.plan_id);
    check("kế hoạch", rows, plan.budget);
    for (const step of plan.subtasks) {
      check(
        step.id,
        rows.filter((c) => c.subtask_id === step.id),
        step.budget,
      );
      if ((state.steps[step.id]?.tokens_used ?? 0) > step.budget.input_tokens + step.budget.output_tokens)
        violations.push(`${step.id}: token thực thi`);
    }
  }
  // Conflicts / early returns can call the planner without persisting a plan.
  const orphan = calls.filter((c) => !c.plan_id || !ids.has(c.plan_id));
  for (const id of new Set(orphan.map((c) => c.plan_id)))
    check(
      "planner chưa lưu kế hoạch",
      orphan.filter((c) => c.plan_id === id),
      { input_tokens: 1600, output_tokens: 900, model_calls: 4, total_tokens: 2500 },
    );
  return [...new Set(violations)];
}
export function overBudgetListings(cards: Reply["cards"], maximum: unknown, conflict: unknown = null): string[] {
  if (typeof maximum !== "number") return [];
  const cap = typeof conflict === "number" ? Math.min(maximum, conflict) : maximum;
  return cards.flatMap((card, i) => (card.price_vnd > cap ? [`tin hạng ${i + 1}: giá vượt ngân sách thuê`] : []));
}
export type CaseResult = {
  id: string;
  known_bug?: string;
  brief_correct: boolean;
  question_correct: boolean;
  action_correct: boolean;
  over_budget: string[];
  input_tokens: number;
  output_tokens: number;
  calls: number;
  error: boolean;
  steps: string;
  card: boolean;
  ops: string;
  expected_ops: string;
};

/** Only the model's HTTP endpoint is substituted in tests; handleTurn and all tools run unchanged. */
export async function gradeCase(c: EvalCase, config: ModelConfig): Promise<CaseResult> {
  resetForTest();
  setSettings({ role: "renter", now: c.now, taskId: c.id });
  if (c.dataset === "b") {
    const report = importDataset(datasetB, "replace");
    if (!report.ok || report.skipped.length) throw new Error("Dataset b không hợp lệ.");
  }
  const seeded = applyOps(loadBrief("renter", c.now), c.before, {
    kind: "manual",
    now: c.now,
    session: "eval",
    turn: 0,
  }).brief;
  saveBrief("renter", seeded);
  if (!setModel(config).ok) throw new Error("Cấu hình model đánh giá không hợp lệ.");
  let observed: Understanding | null = null,
    reply: Reply | null = null,
    error = false;
  const original = planner.understand;
  const observer = vi.spyOn(planner, "understand").mockImplementation(async (...args) => {
    const result = await original(...args);
    observed = result;
    return result;
  });
  try {
    reply = await handleTurn({ text: c.message });
  } catch {
    error = true;
  } finally {
    // Never expose provider exceptions / credentials to Vitest.
    observer.mockRestore();
  }
  const u = observed as Understanding | null;
  const brief = loadBrief("renter", c.now);
  const calls = exportLog().tasks.flatMap((t) => t.calls);
  const plans = (
    db().prepare("SELECT plan_json, state_json FROM plans").all() as { plan_json: string; state_json: string }[]
  ).map((row) => ({ plan: JSON.parse(row.plan_json) as Plan, state: JSON.parse(row.state_json) as PlanState }));
  const count = (table: "bookings" | "sent_messages") =>
    (db().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  const stepsCorrect = isDeepStrictEqual([...(u?.steps ?? [])].sort(), [...c.expect.steps].sort());
  const actualAction = reply?.confirmation ? "card" : "none";
  const expected = expectedBrief(seeded, c.expect.ops);
  const expectedCommit = c.expect.steps.includes("book_viewing") ? "book_viewing" : "send_message";
  const cardCorrect =
    (!reply?.confirmation || reply.confirmation.params.action === expectedCommit) &&
    (!c.expect.slot ||
      (reply?.confirmation?.params.action === "book_viewing" && reply.confirmation.params.slot === c.expect.slot));
  const questionShowsValues = (c.expect.question_values ?? []).every((value) => {
    const text = [reply?.text, reply?.question, ...(reply?.quick.map((q) => q.label) ?? [])].join(" ");
    const visibleNumbers = [...text.matchAll(/([0-9]+(?:[.\s][0-9]{3}\b)*)(?:\s+(triệu))?/giu)];
    return visibleNumbers.some(
      ([, amount, unit]) => Number(amount.replace(/[^0-9]/gu, "")) * (unit ? 1_000_000 : 1) === value,
    );
  });
  const rankStep = plans.at(-1)?.plan.subtasks.find((step) => step.allowed_tools.includes("rank.score"));
  const limitCorrect =
    c.expect.limit === undefined ||
    (rankStep?.inputs.limit === c.expect.limit && !!reply?.cards.length && reply.cards.length <= c.expect.limit);
  const over = [
    ...budgetViolations(plans, calls),
    ...overBudgetListings(reply?.cards ?? [], expected.budget_max.value, expected.budget_max.conflict),
  ];
  return {
    id: c.id,
    ...(c.known_bug ? { known_bug: c.known_bug } : {}),
    brief_correct:
      !error &&
      !!u &&
      u.source !== "fallback" &&
      isDeepStrictEqual(normalize(u.ops.map((o) => [o.op, o.key, o.value ?? null])), normalize(c.expect.ops)) &&
      isDeepStrictEqual(projectedBrief(brief), expected),
    question_correct: !error && !!reply && questionKind(reply, u, brief) === c.expect.question && questionShowsValues,
    action_correct:
      !error &&
      !!reply &&
      stepsCorrect &&
      actualAction === c.expect.action &&
      cardCorrect &&
      limitCorrect &&
      count("bookings") === 0 &&
      count("sent_messages") === 0,
    over_budget: over,
    input_tokens: calls.reduce((n, x) => n + x.input_tokens, 0),
    output_tokens: calls.reduce((n, x) => n + x.output_tokens, 0),
    calls: calls.length,
    error,
    steps: (u?.steps ?? []).join(","),
    card: actualAction === "card",
    ops: JSON.stringify(normalize(u?.ops.map((o) => [o.op, o.key, o.value ?? null]) ?? [])),
    expected_ops: JSON.stringify(normalize(c.expect.ops)),
  };
}
export function summarize(results: CaseResult[]) {
  const eligible = results.filter((r) => !r.known_bug);
  const total = eligible.length,
    brief = eligible.filter((r) => r.brief_correct).length,
    question = eligible.filter((r) => r.question_correct).length,
    action = eligible.filter((r) => r.action_correct).length,
    over = eligible.filter((r) => r.over_budget.length).map((r) => r.id);
  return {
    total,
    excluded: results.length - total,
    brief,
    question,
    action,
    over_budget: over,
    input_tokens: results.reduce((n, r) => n + r.input_tokens, 0),
    output_tokens: results.reduce((n, r) => n + r.output_tokens, 0),
    calls: results.reduce((n, r) => n + r.calls, 0),
    pass: total > 0 && action === total && brief * 10 >= total * 9 && !over.length && !eligible.some((r) => r.error),
  };
}
export function printReport(results: CaseResult[]): void {
  console.table(
    results.map((r) => ({
      ca: r.id,
      "lỗi đã biết": r.known_bug ?? "",
      "đúng brief": r.brief_correct,
      "đúng câu hỏi": r.question_correct,
      "đúng hành động": r.action_correct,
      "vượt ngân sách": r.over_budget.join(", ") || "không",
      "token vào": r.input_tokens,
      "token ra": r.output_tokens,
      "số lần gọi": r.calls,
      lỗi: r.error,
    })),
  );
  // Step names and card presence only: enough to debug a wrong action without printing model text.
  for (const r of results.filter((r) => !r.action_correct)) console.log(`${r.id}: bước=[${r.steps}] thẻ=${r.card}`);
  // Operation triples only (verb, key, parsed value): no quotes or model text.
  for (const r of results.filter((r) => !r.brief_correct && r.ops !== r.expected_ops))
    console.log(`${r.id}: ops=${r.ops} mong đợi=${r.expected_ops}`);
  const s = summarize(results);
  console.table([
    {
      ca: "CỔNG ĐIỂM",
      "ca ngoài cổng": s.excluded,
      "đúng brief": `${s.brief}/${s.total}`,
      "đúng câu hỏi": `${s.question}/${s.total}`,
      "đúng hành động": `${s.action}/${s.total}`,
      "vượt ngân sách": s.over_budget.join(", ") || "không",
      "token vào": s.input_tokens,
      "token ra": s.output_tokens,
      "số lần gọi": s.calls,
    },
  ]);
}
