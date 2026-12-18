import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { db, resetForTest } from "@/lib/db";
import { rt } from "@/lib/runtime";
import { getSettings, setSettings } from "@/lib/settings";
import { callModel, clearKey, modelStatus, setModel, testConnection, type Budget } from "@/lib/llm";
import { exportLog, recoverPending } from "@/lib/usage-log";
import { startFakeOpenAI } from "./helpers/fake-openai";

const key = "test-key-not-real";
const servers: Awaited<ReturnType<typeof startFakeOpenAI>>[] = [];
const freshBudget = (): Budget => ({ total: 2500, input_left: 1600, output_left: 900, calls_left: 4 });
const rows = () => db().prepare("SELECT * FROM calls ORDER BY rowid").all();
const success = (text = "{}", usage: unknown = { prompt_tokens: 40, completion_tokens: 10 }) =>
  Response.json({ choices: [{ message: { content: text }, finish_reason: "stop" }], ...(usage ? { usage } : {}) });
async function server(handler: Parameters<typeof startFakeOpenAI>[0] = () => success()) {
  const fake = await startFakeOpenAI(handler);
  servers.push(fake);
  setModel({ baseUrl: fake.url, model: "fake-one", key });
  return fake;
}
function call(p: Partial<Parameters<typeof callModel>[0]> = {}) {
  return callModel({
    agent: "planner",
    purpose: "plan",
    subtaskId: "S0",
    planId: "P1",
    turn: 1,
    system: "Trả JSON",
    user: "Tìm căn hộ",
    maxOutput: 300,
    timeoutMs: 1000,
    budget: freshBudget(),
    ...p,
  });
}
const sample = () => JSON.parse(readFileSync(new URL("../tests/fixtures/sample-plan.json", import.meta.url), "utf8"));
function savePlan(id = "P1", turn = 1, ms = 90) {
  const plan = { ...sample(), plan_id: id, task_id: getSettings().taskId };
  const state = {
    steps: {
      S0: { status: "done", output: {}, tokens_used: 50, ms, note: null },
      S1: { status: "waiting_user", output: null, tokens_used: 0, ms: 10, note: null },
    },
    waiting: { step: "S1", input: "slot", options: [] },
    replans: 0,
    request: { steps: [], when: null },
  };
  db()
    .prepare("INSERT INTO plans VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(
      id,
      getSettings().taskId,
      getSettings().sessionId,
      "renter",
      turn,
      JSON.stringify(plan),
      JSON.stringify(state),
    );
  return plan;
}
beforeEach(() => resetForTest());
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

test("số request bằng số dòng nhật ký", async () => {
  const fake = await server((_, i) =>
    i === 1
      ? new Response("error", { status: 500 })
      : i === 2
        ? new Response("max_tokens unsupported", { status: 400 })
        : success(),
  );
  await call();
  await call();
  await call();
  await testConnection();
  expect(fake.requests).toHaveLength(5);
  expect(rows()).toHaveLength(fake.requests.length);
  expect(rows().map((r) => r.status)).toEqual(["ok", "error", "error", "ok", "ok"]);
});
test("dòng nhật ký có trước khi server nhận request", async () => {
  let observed: unknown;
  await server(() => {
    observed = rows().at(-1)?.status;
    return success();
  });
  expect((await call()).ok).toBe(true);
  expect(observed).toBe("pending");
});
test("lấy usage của nhà cung cấp, cached ghi riêng và không trừ khỏi input", async () => {
  await server(() =>
    success("{}", { prompt_tokens: 100, completion_tokens: 25, prompt_tokens_details: { cached_tokens: 60 } }),
  );
  const budget = freshBudget();
  await call({ budget });
  expect(rows()[0]).toMatchObject({
    input_tokens: 100,
    cached_input_tokens: 60,
    output_tokens: 25,
    usage_source: "provider",
  });
  expect(budget).toEqual({ total: 2500, input_left: 1500, output_left: 875, calls_left: 3 });
});
test("không có usage → estimated", async () => {
  await server(() => success("1234567", null));
  await call({ system: "abc", user: "1234" });
  expect(rows()[0]).toMatchObject({ input_tokens: 3, output_tokens: 3, usage_source: "estimated" });
});
test("400 nhắc max_tokens → thử max_completion_tokens, lần sau dùng luôn", async () => {
  const fake = await server((_, i) =>
    i === 0 ? Response.json({ error: { message: "Unsupported max_tokens" } }, { status: 400 }) : success(),
  );
  await call();
  await call();
  expect(fake.requests.map((r) => [r.body.max_tokens, r.body.max_completion_tokens])).toEqual([
    [300, undefined],
    [undefined, 300],
    [undefined, 300],
  ]);
  expect(rows()[1].retry_of).toBe(rows()[0].call_id);
});
test("400 nhắc response_format → bỏ response_format", async () => {
  const fake = await server((_, i) =>
    i === 0 ? new Response("response_format unsupported", { status: 400 }) : success(),
  );
  await call();
  await call();
  expect(fake.requests.map((r) => r.body.response_format)).toEqual([{ type: "json_object" }, undefined, undefined]);
  expect(fake.requests.every((r) => !("temperature" in r.body))).toBe(true);
});
test("không đủ ngân sách → không có request nào, reason budget", async () => {
  const fake = await server();
  for (const patch of [{ input_left: 1 }, { output_left: 299 }, { calls_left: 0 }]) {
    expect(await call({ budget: { ...freshBudget(), ...patch } })).toEqual({
      ok: false,
      callId: null,
      reason: "budget",
    });
  }
  expect(fake.requests).toHaveLength(0);
  expect(rows()).toHaveLength(0);
});
test("đã dùng trên 80% tổng token của ngân sách → không gọi nữa, reason budget", async () => {
  const fake = await server();
  expect(
    await call({ maxOutput: 5, budget: { total: 2500, input_left: 400, output_left: 99, calls_left: 4 } }),
  ).toMatchObject({ reason: "budget" });
  expect(fake.requests).toHaveLength(0);
});
test("redirect sang host khác → lỗi, host kia không nhận request", async () => {
  const target = await server();
  const fake = await server(
    () => new Response(null, { status: 307, headers: { location: target.url + "/chat/completions" } }),
  );
  expect(await call()).toMatchObject({ ok: false });
  expect(fake.requests).toHaveLength(1);
  expect(target.requests).toHaveLength(0);
  expect(rows()).toHaveLength(1);
});
test("nội dung gửi đi không có số đầy đủ dù người gọi quên che", async () => {
  const fake = await server();
  await call({ system: "LH 0900000123", user: "62m2 0900000456" });
  const sent = JSON.stringify(fake.requests[0].body);
  expect(sent).not.toContain("0900000123");
  expect(sent).not.toContain("0900000456");
  expect(sent).toContain("090****456");
});
test("đổi host → key bị xóa; đổi tên model → key còn", async () => {
  const fake = await server();
  setModel({ baseUrl: fake.url, model: "fake-two" });
  expect(modelStatus().hasKey).toBe(true);
  const result = setModel({ baseUrl: fake.url.replace("127.0.0.1", "localhost"), model: "fake-two" });
  expect(result.keyCleared).toBe(true);
  expect(modelStatus().hasKey).toBe(false);
  clearKey();
  expect(modelStatus().configured).toBe(true);
});
test("key không có trong DB, exportLog, modelStatus, kết quả lỗi dù server lặp lại key", async () => {
  await server(() => new Response(key, { status: 401 }));
  const error = await call({ purpose: key, user: key });
  expect(error).toMatchObject({ reason: "auth" });
  expect(JSON.stringify([rows(), exportLog(), modelStatus(), error])).not.toContain(key);
  expect(JSON.stringify(db().prepare("SELECT * FROM kv").all())).not.toContain(key);
});
test.each([
  "http://user:pass@localhost/v1",
  "http://localhost/v1?key=value",
  "ftp://localhost/v1",
  "http://localhost/v1#key",
])("URL có user:pass, có query, hoặc không phải http(s) → từ chối: %s", async (baseUrl) => {
  const fake = await server();
  const before = modelStatus();
  expect(setModel({ baseUrl, model: "bad", key })).toMatchObject({ ok: false });
  expect(modelStatus()).toEqual(before);
  expect(fake.requests).toHaveLength(0);
});
test("dán URL kết thúc bằng /chat/completions → tự cắt", async () => {
  const fake = await server();
  expect(setModel({ baseUrl: fake.url + "/chat/completions/", model: "fake-one" }).ok).toBe(true);
  expect(modelStatus().baseUrl).toBe(fake.url);
  await call();
  expect(fake.requests).toHaveLength(1);
});
test("khởi động lại: pending → unknown, có số ước lượng", async () => {
  db()
    .prepare("INSERT INTO calls (call_id, task_id, status, input_tokens, output_tokens) VALUES (?, ?, ?, ?, ?)")
    .run("pending", "T1", "pending", 30, 300);
  recoverPending();
  expect(rows()[0]).toMatchObject({
    status: "unknown",
    input_tokens: 30,
    output_tokens: 300,
    usage_source: "estimated",
  });
});
test("exportLog có đủ mọi trường của mẫu trong đề, ở từng cấp", async () => {
  await server();
  setSettings({ taskId: "T1" });
  const plan = savePlan();
  await call();
  const log = exportLog();
  expect(log).toMatchObject({ run_id: getSettings().runId, model: "fake-one", provider_host: expect.any(String) });
  expect(log.tasks[0]).toMatchObject({
    task_id: "T1",
    duration_ms: 100,
    plan,
    subtasks: [
      { id: "S0", status: "done", tokens_used: 50, token_budget: 2500 },
      { id: "S1", status: "waiting_user", tokens_used: 0, token_budget: 0 },
      ...plan.subtasks
        .slice(2)
        .map((s: { id: string }) => ({ id: s.id, status: "pending", tokens_used: 0, token_budget: 0 })),
    ],
    totals: { calls: 1, input_tokens: 40, output_tokens: 10, total_tokens: 50 },
  });
  expect(log.tasks[0].calls[0]).toMatchObject({
    call_id: expect.any(String),
    turn: 1,
    agent: "planner",
    subtask_id: "S0",
    purpose: "plan",
    input_tokens: 40,
    cached_input_tokens: 0,
    output_tokens: 10,
    usage_source: "provider",
    retry_of: null,
    latency_ms: expect.any(Number),
    model: "fake-one",
    status: "ok",
  });
});
test("đổi model giữa chừng: mỗi dòng giữ đúng model của nó", async () => {
  const fake = await server();
  await call();
  setModel({ baseUrl: fake.url, model: "fake-two" });
  await call();
  expect(exportLog().tasks[0].calls.map((c) => c.model)).toEqual(["fake-one", "fake-two"]);
});
test("một mã có hai kế hoạch → plan là bản mới nhất, bản trước vào previous_plans", () => {
  const old = savePlan("old", 1);
  const latest = savePlan("latest", 2);
  expect(exportLog().tasks[0]).toMatchObject({ plan: latest, previous_plans: [old] });
});
test("chưa đặt mã nhiệm vụ → lần gọi nằm ở task_id untagged", async () => {
  await server();
  await call();
  expect(exportLog().tasks[0].task_id).toBe("untagged");
});
test("lần gọi có plan_id chưa kịp lưu thành kế hoạch → vẫn được xuất và tính vào tổng của nhiệm vụ", async () => {
  await server();
  setSettings({ taskId: "T2" });
  await call();
  expect(exportLog().tasks[0]).toMatchObject({ task_id: "T2", plan: null, totals: { calls: 1, total_tokens: 50 } });
});
test("duration_ms cộng thời gian xử lý, không tính lúc chờ người dùng", () => {
  savePlan();
  expect(exportLog().tasks[0].duration_ms).toBe(100);
  setSettings({ now: "2026-12-31T09:00:00+07:00" });
  expect(exportLog().tasks[0].duration_ms).toBe(100);
});

test("timeout vẫn có đúng một dòng, không retry ngầm và trừ ngân sách", async () => {
  let received!: () => void, release!: () => void;
  const arrived = new Promise<void>((resolve) => {
    received = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fake = await server(async () => {
    received();
    await gate;
    return success();
  });
  const budget = freshBudget();
  const pending = call({ timeoutMs: 100, budget });
  await arrived;
  expect(await pending).toMatchObject({ ok: false, reason: "timeout" });
  release();
  expect(fake.requests).toHaveLength(1);
  expect(rows()).toHaveLength(1);
  expect(rows()[0]).toMatchObject({ status: "error", usage_source: "estimated", output_tokens: 300 });
  expect(budget.calls_left).toBe(3);
  expect(budget.output_left).toBe(600);
  expect(rt().inflight.size).toBe(0);
});
test("Reset hủy request và phản hồi muộn không tạo lại dòng đã xóa", async () => {
  let received!: () => void, release!: () => void;
  const arrived = new Promise<void>((resolve) => {
    received = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await server(async () => {
    received();
    await gate;
    return success(key);
  });
  const pending = call();
  await arrived;
  resetForTest();
  release();
  expect(await pending).toMatchObject({ ok: false, reason: "aborted" });
  expect(rows()).toHaveLength(0);
  expect(rt().inflight.size).toBe(0);
  expect(db().prepare("SELECT * FROM kv").all()).toHaveLength(0);
});
test("model trả key trong nội dung thành công vẫn được che trước khi trả", async () => {
  await server(() => success(`{"text":"${key}, 0900000123"}`));
  const result = await call();
  expect(result).toMatchObject({ ok: true });
  expect(JSON.stringify(result)).not.toContain(key);
  expect(JSON.stringify(result)).not.toContain("0900000123");
});
test.each([401, 403, 429, 500])("HTTP %i được phân loại và không retry", async (status) => {
  const fake = await server(() => Response.json({ error: { message: key } }, { status }));
  expect(await call()).toMatchObject({
    ok: false,
    reason: status === 429 ? "rate_limit" : status === 500 ? "http" : "auth",
  });
  expect(fake.requests).toHaveLength(1);
  expect(rows()).toHaveLength(1);
});
test("không có model → 0 request và không trừ ngân sách", async () => {
  const budget = freshBudget();
  expect(await call({ budget })).toEqual({ ok: false, callId: null, reason: "no_model" });
  expect(budget).toEqual(freshBudget());
  expect(rows()).toHaveLength(0);
});
test("trần output hết và text rỗng được trả truncated, retryOf liên kết lần thử của planner", async () => {
  const fake = await server((_, i) =>
    i === 0
      ? Response.json({
          choices: [{ message: { content: "" }, finish_reason: "length" }],
          usage: { prompt_tokens: 40, completion_tokens: 300 },
        })
      : success(),
  );
  const budget = freshBudget();
  const first = await call({ budget });
  expect(first).toMatchObject({ ok: true, text: "", truncated: true });
  const second = await call({ budget, maxOutput: 600, retryOf: first.callId! });
  expect(second.ok).toBe(true);
  expect(rows()[1].retry_of).toBe(first.callId);
  expect(fake.requests.map((r) => r.body.max_tokens)).toEqual([300, 600]);
  expect(budget.calls_left).toBe(2);
});
test("hai lần dò tương thích đều tính ngân sách và được nhớ", async () => {
  const fake = await server((_, i) =>
    i === 0
      ? new Response("max_tokens unsupported", { status: 400 })
      : i === 1
        ? new Response("response_format unsupported", { status: 400 })
        : success(),
  );
  const budget = freshBudget();
  expect((await call({ budget })).ok).toBe(true);
  expect(budget.calls_left).toBe(1);
  expect(rows()).toHaveLength(3);
  expect(rows()[2].retry_of).toBe(rows()[1].call_id);
  expect(rt().compat).toEqual({ tokenParam: "max_completion_tokens", jsonMode: false });
  await call();
  expect(fake.requests[3].body).toMatchObject({ max_completion_tokens: 300 });
  expect(fake.requests[3].body.response_format).toBeUndefined();
});
test("hết số lần gọi giữa lúc dò thì không gửi thêm request", async () => {
  const fake = await server(() => new Response("max_tokens unsupported", { status: 400 }));
  expect(await call({ budget: { ...freshBudget(), calls_left: 1 } })).toMatchObject({ reason: "budget" });
  expect(fake.requests).toHaveLength(1);
  expect(rows()).toHaveLength(1);
});
test("đổi cấu hình lúc request chạy giữ model cũ cho dòng đó, không ghi đè compat mới", async () => {
  let received!: () => void, release!: () => void;
  const arrived = new Promise<void>((resolve) => {
    received = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fake = await server(async (_, i) => {
    if (i === 0) {
      received();
      await gate;
      return new Response("max_tokens unsupported", { status: 400 });
    }
    return success();
  });
  const pending = call();
  await arrived;
  setModel({ baseUrl: fake.url, model: "fake-two" });
  release();
  await pending;
  expect(rows().map((r) => r.model)).toEqual(["fake-one", "fake-one"]);
  expect(rt().compat).toEqual({ tokenParam: "max_tokens", jsonMode: true });
  await call();
  expect(rows()[2].model).toBe("fake-two");
});
test("key chỉ đi trong header và model cục bộ để key trống không có Authorization", async () => {
  const fake = await server();
  await call();
  expect(fake.requests[0].headers.get("authorization")).toBe(`Bearer ${key}`);
  expect(JSON.stringify(fake.requests[0].body)).not.toContain(key);
  clearKey();
  await call();
  expect(fake.requests[1].headers.has("authorization")).toBe(false);
});
test("usage không hợp lệ hoặc thiếu một phần không tạo NaN hay giảm usage hợp lệ", async () => {
  await server(() =>
    success("abcdef", { prompt_tokens: 30, completion_tokens: -1, prompt_tokens_details: { cached_tokens: "bad" } }),
  );
  const budget = freshBudget();
  await call({ budget });
  expect(rows()[0]).toMatchObject({
    input_tokens: 30,
    output_tokens: 2,
    cached_input_tokens: 0,
    usage_source: "estimated",
  });
  expect(budget.input_left).toBe(1570);
  expect(budget.output_left).toBe(898);
});
test("duration cộng kế hoạch trước và call chưa lưu, không đếm đôi latency S0", async () => {
  await server();
  savePlan("P1", 1, 100);
  savePlan("P2", 2, 200);
  await call({ planId: "P1" });
  await call({ planId: "not-saved" });
  const task = exportLog().tasks[0];
  expect(task.duration_ms).toBe(320 + task.calls[1].latency_ms);
  expect(task.totals.calls).toBe(2);
});

test("mở lại DB tự gọi recoverPending, chỉ đổi dòng pending", () => {
  const directory = mkdtempSync(join(tmpdir(), "gofind-usage-"));
  const globalStore = globalThis as typeof globalThis & { __gofindDatabase?: ReturnType<typeof db> };
  const original = globalStore.__gofindDatabase;
  const originalDirectory = process.env.DATA_DIR;
  try {
    delete globalStore.__gofindDatabase;
    process.env.DATA_DIR = directory;
    db()
      .prepare("INSERT INTO calls (call_id, task_id, status, input_tokens, output_tokens) VALUES (?, ?, ?, ?, ?)")
      .run("interrupted", "T1", "pending", 12, 300);
    db()
      .prepare("INSERT INTO calls (call_id, task_id, status, input_tokens, output_tokens) VALUES (?, ?, ?, ?, ?)")
      .run("finished", "T1", "ok", 12, 3);
    db().close();
    delete globalStore.__gofindDatabase;
    expect(db().prepare("SELECT * FROM calls WHERE call_id = 'interrupted'").get()).toMatchObject({
      status: "unknown",
      input_tokens: 12,
      output_tokens: 300,
      usage_source: "estimated",
    });
    expect(db().prepare("SELECT status FROM calls WHERE call_id = 'finished'").get()).toMatchObject({ status: "ok" });
  } finally {
    globalStore.__gofindDatabase?.close();
    globalStore.__gofindDatabase = original;
    if (originalDirectory === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = originalDirectory;
    rmSync(directory, { recursive: true, force: true });
  }
});

test("lỗi mạng chỉ localhost, vẫn có dòng log và không lộ lỗi gốc", async () => {
  const fake = await server();
  await fake.close();
  servers.splice(servers.indexOf(fake), 1);
  expect(await call()).toMatchObject({ ok: false, reason: "network" });
  expect(rows()).toHaveLength(1);
  expect(rows()[0].status).toBe("error");
});

test("đổi host cùng key mới giữ key mới và bỏ key cũ", async () => {
  const old = await server();
  const next = await startFakeOpenAI(() => success());
  servers.push(next);
  const newKey = "test-key-not-real-new";
  expect(setModel({ baseUrl: next.url, model: "fake-two", key: newKey })).toMatchObject({ ok: true, keyCleared: true });
  expect(modelStatus().hasKey).toBe(true);
  expect((await call()).ok).toBe(true);
  expect(old.requests).toHaveLength(0);
  expect(next.requests[0].headers.get("authorization")).toBe(`Bearer ${newKey}`);
});

test("connect bị từ chối tính output 0, lỗi không rõ đã gửi vẫn tính trần", async () => {
  const fake = await server();
  await fake.close();
  servers.splice(servers.indexOf(fake), 1);
  const budget = freshBudget();
  expect(await call({ budget })).toMatchObject({ reason: "network" });
  expect(rows()[0]).toMatchObject({ output_tokens: 0, usage_source: "estimated" });
  expect(budget.output_left).toBe(900);

  // An unclassified transport failure may have happened after the request was sent.
  const fetchMock = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new TypeError("fetch failed"));
  await call();
  expect(rows()[1].output_tokens).toBe(300);

  // Even a connect-looking error cannot cancel usage once response headers arrived.
  fetchMock.mockResolvedValueOnce(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.error(Object.assign(new Error("stream failed"), { code: "ECONNREFUSED" }));
        },
      }),
    ),
  );
  await call();
  expect(rows()[2].output_tokens).toBe(300);
});

test("latency lưu nguyên mili giây, export làm tròn cả latency cũ và duration", async () => {
  await server();
  let time = 10.25;
  vi.spyOn(performance, "now").mockImplementation(() => time);
  vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () => {
    time = 22.9;
    return success();
  });
  await call({ planId: null });
  expect(rows()[0].latency_ms).toBe(13);
  savePlan("P1", 1, 90.4);
  // Existing rows may predate integer-millisecond storage.
  db().prepare("UPDATE calls SET latency_ms = 13.6").run();
  const task = exportLog().tasks[0];
  expect(task.calls[0].latency_ms).toBe(14);
  expect(task.duration_ms).toBe(114);
});

const truncatedReply = () =>
  Response.json({
    choices: [{ message: { content: "" }, finish_reason: "length" }],
    usage: { prompt_tokens: 40, completion_tokens: 300 },
  });

test("câu trả lời bị cắt cụt thì lần gọi sau xin suy luận ít; không cắt cụt thì không gửi", async () => {
  const fake = await server((_, i) => (i === 0 ? truncatedReply() : success()));
  await call();
  expect(rt().compat.reasoning).toBe("low");
  await call();
  expect(fake.requests[0].body.reasoning_effort).toBeUndefined();
  expect(fake.requests[1].body.reasoning_effort).toBe("low");
});

test("nhà cung cấp từ chối reasoning_effort thì bỏ tham số, thử lại và nhớ lại", async () => {
  const fake = await server((_, i) =>
    i === 0
      ? truncatedReply()
      : i === 1
        ? new Response("Unknown parameter: reasoning_effort", { status: 400 })
        : success(),
  );
  await call();
  expect((await call({ budget: freshBudget() })).ok).toBe(true);
  expect(rt().compat.reasoning).toBe("rejected");
  expect(fake.requests[2].body.reasoning_effort).toBeUndefined();
  await call();
  expect(fake.requests[3].body.reasoning_effort).toBeUndefined();
});

test("model trả lời đủ thì không bao giờ gửi reasoning_effort", async () => {
  const fake = await server();
  await call();
  await call();
  expect(rt().compat.reasoning).toBeUndefined();
  expect(fake.requests.every((r) => r.body.reasoning_effort === undefined)).toBe(true);
});
