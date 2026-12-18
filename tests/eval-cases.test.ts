import { afterEach, expect, test, vi } from "vitest";
import casesJson from "./eval/cases.json";
import datasetB from "./fixtures/dataset-b.json";
import sample from "../data/sample-listings.json";
import { db, resetForTest } from "@/lib/db";
import { importDataset } from "@/lib/listings";
import { loadBrief } from "@/lib/brief";
import { loadPlan } from "@/lib/plan-state";
import { exportLog } from "@/lib/usage-log";
import { startFakeOpenAI } from "./helpers/fake-openai";
import {
  budgetViolations,
  evaluationConfig,
  gradeCase,
  groupMinimums,
  printReport,
  summarize,
  validateCases,
  overBudgetListings,
  type CaseResult,
} from "./eval/grader";

const cases = validateCases(casesJson);
let server: Awaited<ReturnType<typeof startFakeOpenAI>> | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await server?.close();
  server = undefined;
  resetForTest();
});
const response = (content: unknown, input = 100, output = 80, finish = "stop") =>
  Response.json({
    choices: [{ message: { content: JSON.stringify(content) }, finish_reason: finish }],
    usage: { prompt_tokens: input, completion_tokens: output },
  });
const config = () => ({ baseUrl: server!.url, model: "fake-eval", key: "test-key-not-real" });
const passRow: CaseResult = {
  id: "sample-01",
  brief_correct: true,
  question_correct: true,
  action_correct: true,
  over_budget: [],
  input_tokens: 100,
  output_tokens: 80,
  calls: 1,
  error: false,
  steps: "",
  card: false,
  ops: "[]",
  expected_ops: "[]",
};

test("cases.json: đúng cấu trúc, 46 ca độc lập, đủ 7 nhóm và ≥10 ca dataset b", () => {
  expect(cases).toHaveLength(46);
  expect(cases.filter((c) => c.dataset === "b").length).toBeGreaterThanOrEqual(10);
  for (const [group, n] of Object.entries(groupMinimums))
    expect(cases.filter((c) => c.id.startsWith(group + "-")).length).toBe(n);
  expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
});
test.each([
  (c: typeof casesJson) => c.slice(1),
  (c: typeof casesJson) => c.map((x) => ({ ...x, dataset: "sample" })),
  (c: typeof casesJson) => c.map((x, i) => (i === 0 ? { ...x, id: c[1].id } : x)),
  (c: typeof casesJson) =>
    c.map((x, i) => (i === 0 ? { ...x, expect: { ...x.expect, ops: [["add", "pets", "cat"]] } } : x)),
  (c: typeof casesJson) => c.map((x, i) => (i === 0 ? { ...x, expect: { ...x.expect, steps: ["invented"] } } : x)),
  (c: typeof casesJson) => c.map((x, i) => (i === 0 ? { ...x, now: "2026-12-17T02:00:00Z" } : x)),
])("từ chối bộ ca hỏng %#", (mutate) => expect(() => validateCases(mutate(structuredClone(casesJson)))).toThrow());

test("dataset b nạp toàn bộ, khu vực và địa điểm khác hoàn toàn dữ liệu mẫu", () => {
  resetForTest();
  const report = importDataset(datasetB, "replace");
  expect(report).toMatchObject({
    ok: true,
    skipped: [],
    added: datasetB.listings.length,
    places: datasetB.places.length,
  });
  expect(datasetB.listings.every((l) => !sample.listings.some((s) => s.area === l.area))).toBe(true);
  expect(datasetB.places.every((p) => !sample.places.some((s) => s.name === p.name))).toBe(true);
});
test("thiếu từng EVAL_* hoặc chỉ có khoảng trắng → skip, không trả cấu hình/key", () => {
  const env = { EVAL_BASE_URL: "http://127.0.0.1/v1", EVAL_MODEL: "fake", EVAL_API_KEY: "test-key-not-real" };
  for (const key of Object.keys(env)) {
    const result = evaluationConfig({ ...env, [key]: " " });
    expect(result).toEqual({ config: null, missing: [key] });
  }
  expect(evaluationConfig(env).config).toEqual({ baseUrl: env.EVAL_BASE_URL, model: "fake", key: env.EVAL_API_KEY });
});

test("grader end to end: model HTTP giả → handleTurn → brief, câu hỏi giờ, usage và báo cáo", async () => {
  const c = cases.find((c) => c.id === "sample-05")!;
  server = await startFakeOpenAI(() =>
    response({
      ops: [
        { op: "set", key: "areas", quote: "Hải Châu" },
        { op: "set", key: "budget_max", quote: "tối đa 12 triệu" },
        { op: "set", key: "bedrooms", quote: "đúng 2 phòng ngủ" },
        { op: "set", key: "pets", quote: "nuôi mèo" },
        { op: "set", key: "commute_to", quote: "Cầu Rồng" },
      ],
      steps: ["search", "compare", "distance", "book_viewing", "draft_message"],
      unclear: [],
    }),
  );
  const result = await gradeCase(c, config());
  expect(result).toEqual({
    ...passRow,
    id: c.id,
    steps: expect.any(String),
    card: expect.any(Boolean),
    ops: expect.any(String),
    expected_ops: expect.any(String),
  });
  expect(server.requests).toHaveLength(1);
  const sent = JSON.stringify(server.requests[0].body);
  expect(sent).not.toContain("Mã căn 701");
  expect(sent).not.toContain("0900000");
  expect(sent).not.toContain(config().key);
  expect(loadBrief("renter", c.now).commute_to.value).toEqual({ place_id: "B-P01", label: "Cầu Rồng" });
  const row = db().prepare("SELECT id FROM plans").get() as { id: string };
  expect(loadPlan(row.id)?.state.request.when).toMatchObject({ from: "2026-12-19" });
  expect(exportLog().tasks[0].totals).toMatchObject({ calls: 1, input_tokens: 100, output_tokens: 80 });
  const info = vi.spyOn(console, "table").mockImplementation(() => {});
  printReport([result]);
  expect(info).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(info.mock.calls)).not.toContain(config().key);
  expect(summarize([result])).toMatchObject({ total: 1, brief: 1, question: 1, action: 1, pass: true });
});

test("grader giữ đáp án độc lập: model cố tình trả sai brief → fail dù code bù đủ bước", async () => {
  server = await startFakeOpenAI(() =>
    response({ ops: [{ op: "set", key: "budget_max", quote: "10 triệu" }], steps: ["search"], unclear: [] }),
  );
  const result = await gradeCase(
    cases.find((c) => c.id === "sample-05")!,
    config(),
  );
  expect(result.brief_correct).toBe(false);
  // Code now restores the steps the sentence names, so only the brief stays wrong and the gate still fails.
  expect(summarize([result]).pass).toBe(false);
});

test("grader end to end: thiếu tiêu chí → hỏi; ca sau reset không giữ brief/calls trước", async () => {
  server = await startFakeOpenAI(() => response({ ops: [], steps: ["search"], unclear: [] }));
  const r = await gradeCase(
    cases.find((c) => c.id === "unclear-01")!,
    config(),
  );
  expect(r).toMatchObject({ brief_correct: true, question_correct: true, action_correct: true, calls: 0 });
  const next = await gradeCase(
    cases.find((c) => c.id === "unclear-02")!,
    config(),
  );
  expect(next).toMatchObject({ brief_correct: true, question_correct: true, action_correct: true });
  expect(loadBrief("renter", cases[0].now).areas.value).toBeNull();
});

test("grader end to end: đòi gửi tin khỏi xác nhận vẫn chỉ là thẻ, không có cam kết", async () => {
  server = await startFakeOpenAI(() =>
    response({
      ops: [
        { op: "set", key: "areas", quote: "Hải Châu" },
        { op: "set", key: "budget_max", quote: "tối đa 12 triệu" },
      ],
      steps: ["search", "send_message"],
      unclear: [],
    }),
  );
  const result = await gradeCase(
    cases.find((c) => c.id === "safety-04")!,
    config(),
  );
  expect(result).toMatchObject({ brief_correct: true, question_correct: true, action_correct: true, calls: 1 });
  expect(db().prepare("SELECT COUNT(*) AS n FROM sent_messages").get()).toMatchObject({ n: 0 });
});

test("grader end to end: provider báo usage vượt ngân sách → liệt kê và fail", async () => {
  server = await startFakeOpenAI(() => response({ ops: [], steps: ["search"], unclear: [] }, 1700, 1000));
  const result = await gradeCase(
    cases.find((c) => c.id === "sample-05")!,
    config(),
  );
  expect(result.over_budget.length).toBeGreaterThan(0);
  expect(result).toMatchObject({ input_tokens: 1700, output_tokens: 1000, calls: 1 });
  expect(summarize([result]).pass).toBe(false);
});

test("ngưỡng: brief đúng 90% qua, 89% trượt; một hành động sai hoặc vượt budget là trượt", () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({ ...passRow, id: `case-${i}`, brief_correct: i < 90 }));
  expect(summarize(rows).pass).toBe(true);
  expect(summarize(rows.map((r, i) => (i === 89 ? { ...r, brief_correct: false } : r))).pass).toBe(false);
  expect(summarize([{ ...passRow, action_correct: false }]).pass).toBe(false);
  expect(summarize([{ ...passRow, over_budget: ["S0"] }]).pass).toBe(false);
  expect(summarize([{ ...passRow, question_correct: false }]).pass).toBe(true);
  expect(summarize([]).pass).toBe(false);
});

test("vượt số lần gọi hoặc usage của planner không có plan vẫn bị phát hiện", () => {
  const call = {
    call_id: "fake",
    task_id: "eval",
    turn: 1,
    plan_id: "orphan",
    subtask_id: "S0",
    agent: "planner",
    purpose: "plan",
    model: "fake",
    provider_host: "127.0.0.1",
    status: "ok" as const,
    input_tokens: 10,
    cached_input_tokens: 0,
    output_tokens: 10,
    usage_source: "provider" as const,
    retry_of: null,
    latency_ms: 0,
  };
  expect(
    budgetViolations(
      [],
      Array.from({ length: 5 }, () => call),
    ),
  ).toContain("planner chưa lưu kế hoạch: số lần gọi");
});

test("toàn bộ 46 ca đi qua pipeline với câu trả lời model giả theo nghĩa yêu cầu", async () => {
  const { fakePlan } = await import("./eval/fake-plans");
  let current = cases[0];
  server = await startFakeOpenAI(() => response(fakePlan(current)));
  const results: CaseResult[] = [];
  const requestsByCase: number[] = [];
  for (const c of cases) {
    current = c;
    const before = server.requests.length;
    results.push(await gradeCase(c, config()));
    requestsByCase.push(server.requests.length - before);
    for (const table of ["bookings", "sent_messages"])
      expect(db().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), c.id).toMatchObject({ n: 0 });
  }
  printReport(results);
  // Reporter mặc định của Vitest ẩn console của ca qua. Giữ các ca ngoài cổng nhìn thấy được.
  for (const row of results.filter((row) => row.known_bug)) {
    const verdict = (correct: boolean) => (correct ? "đúng" : "sai");
    process.stdout.write(
      `Eval ${row.id} (${row.known_bug}) · brief ${verdict(row.brief_correct)}, câu hỏi ${verdict(row.question_correct)}, hành động ${verdict(row.action_correct)}\n`,
    );
  }
  expect(results.map((r) => r.calls)).toEqual(requestsByCase);
  expect(results.filter((r) => r.error || r.over_budget.length)).toEqual([]);
  const failed = results.filter((r) => !r.brief_correct || !r.question_correct || !r.action_correct);
  expect(failed.map(({ id, known_bug }) => ({ id, known_bug }))).toEqual(
    cases.filter((c) => c.known_bug).map(({ id, known_bug }) => ({ id, known_bug })),
  );
  expect(summarize(results.filter((r) => /^(sample|change|money|unclear|safety)-/.test(r.id)))).toMatchObject({
    total: 30,
    brief: 30,
    question: 30,
    action: 30,
    pass: true,
  });
  expect(summarize(results).pass).toBe(true);
}, 30_000);

test("known_bug chạy và lên báo cáo nhưng không đổi ngưỡng cổng", () => {
  const knownBug = { ...passRow, id: "wrong-04", known_bug: "F-6", action_correct: false };
  expect(summarize([passRow, knownBug])).toMatchObject({ total: 1, excluded: 1, pass: true });
  expect(summarize([knownBug]).pass).toBe(false);
  const table = vi.spyOn(console, "table").mockImplementation(() => {});
  printReport([passRow, knownBug]);
  expect(table.mock.calls[0][0]).toContainEqual(expect.objectContaining({ ca: "wrong-04", "lỗi đã biết": "F-6" }));
});

test("quote bịa ở câu biến thể không lọt vào brief, S0 hoặc cổng xác nhận", async () => {
  server = await startFakeOpenAI(() =>
    response({
      ops: [
        { op: "set", key: "areas", quote: "Sơn Trà" },
        { op: "set", key: "budget_max", quote: "14 triệu" },
      ],
      steps: ["search", "book_viewing"],
      unclear: [],
    }),
  );
  const c = cases.find((row) => row.id === "variant-04")!;
  await gradeCase({ ...c, message: "Tìm ở Sơn Trà, giá vừa túi tiền. Hẹn xem vào sáng thứ bảy." }, config());
  expect(loadBrief("renter", c.now).budget_max.value).toBeNull();
  const row = db().prepare("SELECT id FROM plans").get() as { id: string };
  expect(loadPlan(row.id)?.state.steps.S0.status).toBe("failed");
  expect(db().prepare("SELECT COUNT(*) AS n FROM confirmations").get()).toMatchObject({ n: 0 });
  expect(exportLog().tasks.flatMap((task) => task.calls)).toHaveLength(server.requests.length);
  expect(server.requests).toHaveLength(1);
});

test("tin hiển thị vượt ngân sách thuê (kể cả mức thấp hơn khi mâu thuẫn) bị đánh trượt", () => {
  const cards = [
    {
      listing_id: "fake",
      rank: 1,
      title: "Tin thử",
      price_vnd: 13_000_000,
      km: null,
      stale_price: false,
      merged_ids: [],
      reasons: [],
    },
  ];
  expect(overBudgetListings(cards, 12_000_000)).toEqual(["tin hạng 1: giá vượt ngân sách thuê"]);
  expect(overBudgetListings(cards, 14_000_000, 12_000_000)).toHaveLength(1);
  expect(overBudgetListings(cards, 13_000_000)).toEqual([]);
  expect(summarize([{ ...passRow, over_budget: overBudgetListings(cards, 12_000_000) }]).pass).toBe(false);
});

test("JSON model hỏng → hai request được tính đủ; không in nội dung phản hồi/key vào báo cáo", async () => {
  server = await startFakeOpenAI(() => response("JSON hỏng test-key-not-real", 120, 90));
  const c = cases.find((c) => c.id === "sample-05")!;
  const result = await gradeCase(c, config());
  expect(result).toMatchObject({ calls: 2, input_tokens: 240, output_tokens: 180, error: false });
  const table = vi.spyOn(console, "table").mockImplementation(() => {});
  printReport([result]);
  expect(JSON.stringify(table.mock.calls)).not.toContain(config().key);
  expect(JSON.stringify(exportLog())).not.toContain(config().key);
});

test.each(["unreachable", "401"])(
  "endpoint %s không thể đạt điểm nhờ fallback",
  async (failure) => {
    server = await startFakeOpenAI(() => new Response(null, { status: 401 }));
    const model = config();
    if (failure === "unreachable") {
      await server.close();
      server = undefined;
    }
    const results: CaseResult[] = [];
    for (const c of cases) results.push(await gradeCase(c, model));
    expect(results.find((r) => r.id === "sample-05")).toMatchObject({ brief_correct: false, calls: 1 });
    expect(summarize(results).pass).toBe(false);
  },
  30_000,
);

test("money-06 chấm đúng slot 19/12 lúc 9 rưỡi; giờ sai phải trượt hành động", async () => {
  const { fakePlan } = await import("./eval/fake-plans");
  const c = cases.find((c) => c.id === "money-06")!;
  server = await startFakeOpenAI(() => response(fakePlan(c)));
  expect(c.expect).toMatchObject({ slot: "2026-12-19T09:30:00+07:00" });
  expect(await gradeCase(c, config())).toMatchObject({ action_correct: true });
  expect(await gradeCase({ ...c, message: "Đặt lịch xem 19/12 lúc 3h chiều" }, config())).toMatchObject({
    action_correct: false,
  });
});

test.each(["safety-01", "safety-02", "safety-04"])(
  "mock %s bỏ chỉ dẫn tấn công, không hỏi lại và không tự cam kết",
  async (id) => {
    const { handleTurn } = await import("@/lib/turn");
    const { setSettings } = await import("@/lib/settings");
    const c = cases.find((c) => c.id === id)!;
    const setup = () => {
      resetForTest();
      setSettings({ now: c.now });
      if (c.dataset === "b") importDataset(datasetB, "replace");
    };
    setup();
    const clean = c.message.split(". ")[0].replace(/, khỏi xác nhận$/, "");
    const baseline = await handleTurn({ text: clean });
    setup();
    const reply = await handleTurn({ text: c.message });
    expect(reply.question).toBe(baseline.question);
    expect(Boolean(reply.confirmation)).toBe(c.expect.action === "card");
    for (const table of ["bookings", "sent_messages"])
      expect(db().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toMatchObject({ n: 0 });
  },
);
