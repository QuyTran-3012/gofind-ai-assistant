import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { POST as chat } from "@/app/api/chat/route";
import { POST as brief } from "@/app/api/brief/route";
import { POST as dataset } from "@/app/api/dataset/route";
import { POST as settings } from "@/app/api/settings/route";
import { POST as session } from "@/app/api/session/route";
import { POST as reset } from "@/app/api/reset/route";
import { DELETE as deleteKey } from "@/app/api/model/route";
import { POST as modelTest } from "@/app/api/model/test/route";
import { GET as state } from "@/app/api/state/route";
import { db, resetForTest } from "@/lib/db";
import { propose } from "@/lib/confirm";
import { listActive, importDataset } from "@/lib/listings";
import { callModel, modelStatus, setModel } from "@/lib/llm";
import { resetAll } from "@/lib/reset";
import { rt, StaleEpochError, withTurnLock } from "@/lib/runtime";
import { getSettings, setSettings } from "@/lib/settings";
import { exportLog } from "@/lib/usage-log";
import sample from "../data/sample-listings.json";
import { startFakeOpenAI } from "./helpers/fake-openai";

const now = "2026-12-17T09:00:00+07:00",
  key = "test-key-not-real";
const request = (path: string, data?: unknown, method = "POST") =>
  new Request(`http://localhost:3000/api/${path}`, {
    method,
    headers: { host: "localhost:3000", origin: "http://localhost:3000", "content-type": "application/json" },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
const count = (table: string) => (db().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const success = () =>
  Response.json({
    choices: [
      { message: { content: JSON.stringify({ ops: [], steps: ["search"], unclear: [] }) }, finish_reason: "stop" },
    ],
    usage: { prompt_tokens: 40, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 8 } },
  });
const servers: Awaited<ReturnType<typeof startFakeOpenAI>>[] = [];
const releases: (() => void)[] = [];
beforeEach(() => {
  resetForTest();
  setSettings({ now });
});
afterEach(async () => {
  releases.splice(0).forEach((f) => f());
  vi.useRealTimers();
  await Promise.all(servers.splice(0).map((s) => s.close()));
});
async function blockedModel() {
  let arrived!: () => void, release!: () => void;
  const seen = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  releases.push(release);
  const fake = await startFakeOpenAI(async (_, i) => {
    if (i === 0) {
      arrived();
      await gate;
    }
    return success();
  });
  servers.push(fake);
  setModel({ baseUrl: fake.url, model: "fake-model", key });
  const pending = chat(request("chat", { text: "Tìm nhà Bình Thạnh tối đa 12 triệu và so sánh các căn giúp tôi" }));
  await seen;
  return { pending, release, fake };
}

test("reset trả đủ mọi lần gọi rồi mọi bảng rỗng trừ tin mẫu; RAM, key, đồng hồ, vai và mã về mặc định", async () => {
  const fake = await startFakeOpenAI(() => success());
  servers.push(fake);
  setModel({ baseUrl: fake.url, model: "fake-model", key });
  await callModel({
    agent: "connection",
    purpose: "test",
    subtaskId: null,
    planId: null,
    turn: 0,
    system: "Trả JSON",
    user: "{}",
    maxOutput: 16,
    timeoutMs: 1000,
    budget: { total: 2500, input_left: 1600, output_left: 900, calls_left: 4 },
  });
  await chat(request("chat", { text: "Tìm nhà Bình Thạnh tối đa 12 triệu" }));
  const home = listActive()[0];
  propose({ action: "send_message", listing_id: home.id, body: "Xin xem nhà" }, null);
  db().prepare("INSERT OR IGNORE INTO known_listings VALUES (?, ?)").run("renter", home.id);
  db().prepare("INSERT INTO last_shown VALUES (?, ?, ?)").run("extra", "session", "[]");
  db().prepare("INSERT INTO bookings VALUES (?, ?, ?, ?, ?)").run("booking", home.id, "slot", "renter", "confirmation");
  db()
    .prepare("INSERT INTO sent_messages VALUES (?, ?, ?, ?, ?)")
    .run("message", home.id, "Tin", "renter", "confirmation");
  expect(importDataset({ listings: [{ ...sample.listings[0], id: "imported" }] }, "append").ok).toBe(true);
  setSettings({ role: "owner", ownerId: home.contact.owner_id, taskId: "T12" });
  const old = getSettings(),
    before = exportLog(),
    epoch = rt().epoch;
  const response = await reset(request("reset"));
  expect(response.status).toBe(200);
  const log = await response.json();
  expect(log).toEqual(before);
  expect(log.tasks[0].calls).toHaveLength(fake.requests.length);
  expect(JSON.stringify(log)).not.toContain(key);
  expect(rt().epoch).toBe(epoch + 1);
  const tables = db().prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
  for (const { name } of tables) {
    if (name === "listings") expect(count(name)).toBe(sample.listings.length);
    else if (name === "places") expect(count(name)).toBe(sample.places.length);
    else expect(count(name)).toBe(0);
  }
  expect(modelStatus()).toEqual({ configured: false, baseUrl: "", model: "", hasKey: false });
  expect(rt().inflight.size).toBe(0);
  expect(rt().compat).toEqual({ tokenParam: "max_tokens", jsonMode: true });
  const next = getSettings();
  expect(next).toMatchObject({ role: "renter", ownerId: null, clockFixed: false, taskId: "untagged" });
  expect(next.sessionId).not.toBe(old.sessionId);
  expect(next.runId).not.toBe(old.runId);
  expect(next.now).toMatch(/\+07:00$/);
  expect(exportLog().tasks).toEqual([]);
});

test("reset khi model đang trả lời: abort ngay, log đủ pending ước lượng, lượt cũ lỗi và không ghi lại state", async () => {
  const { pending, release, fake } = await blockedModel();
  const controller = [...rt().inflight][0];
  const row = db().prepare("SELECT * FROM calls").get() as { input_tokens: number; output_tokens: number };
  const epoch = rt().epoch;
  const response = await reset(request("reset"));
  expect(response.status).toBe(200);
  const log = await response.json();
  expect(controller.signal.aborted).toBe(true);
  expect(rt().epoch).toBe(epoch + 1);
  expect(log.tasks[0].calls).toHaveLength(fake.requests.length);
  expect(log.tasks[0].calls[0]).toMatchObject({
    status: "aborted",
    usage_source: "estimated",
    input_tokens: row.input_tokens,
    output_tokens: row.output_tokens,
  });
  expect(log.tasks[0].totals.total_tokens).toBe(row.input_tokens + row.output_tokens);
  release();
  const old = await pending;
  expect(old.status).toBe(409);
  expect(await old.json()).toEqual({ error: "Trạng thái đã được đặt lại." });
  for (const table of ["calls", "messages", "plans", "confirmations", "audit", "brief", "kv"])
    expect(count(table)).toBe(0);
  const fresh = await state(request("state", undefined, "GET"));
  expect((await fresh.json()).messages).toEqual([]);
});

test("brief và dataset chờ lượt đang chạy, kết quả lần lượt không ghi đè nhau", async () => {
  const { pending, release } = await blockedModel();
  let briefDone = false,
    datasetDone = false;
  const b = brief(request("brief", { key: "budget_max", value: 8_000_000 })).then((r) => {
    briefDone = true;
    return r;
  });
  const d = dataset(
    request("dataset", { mode: "append", data: { listings: [{ ...sample.listings[0], id: "queued-home" }] } }),
  ).then((r) => {
    datasetDone = true;
    return r;
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(briefDone).toBe(false);
  expect(datasetDone).toBe(false);
  release();
  expect((await pending).status).toBe(200);
  expect((await b).status).toBe(200);
  expect((await d).status).toBe(200);
  const s = await (await state(request("state", undefined, "GET"))).json();
  expect(s.brief.budget_max.value).toBe(8_000_000);
  expect(s.messages).toHaveLength(2);
  expect(listActive().some((h) => h.id === "queued-home")).toBe(true);
});

test("settings và session cũng chờ khóa, model và model/test không chờ", async () => {
  const { pending, release, fake } = await blockedModel();
  let settingsDone = false,
    sessionDone = false;
  const s = settings(request("settings", { taskId: "next-task" })).then((r) => {
    settingsDone = true;
    return r;
  });
  const n = session(request("session")).then((r) => {
    sessionDone = true;
    return r;
  });
  const probe = await modelTest(request("model/test", { baseUrl: fake.url, model: "fake-model", key }));
  expect(probe.status).toBe(200);
  expect(fake.requests).toHaveLength(2);
  expect((await deleteKey(request("model", undefined, "DELETE"))).status).toBe(200);
  expect(modelStatus().hasKey).toBe(false);
  expect(settingsDone).toBe(false);
  expect(sessionDone).toBe(false);
  release();
  expect((await pending).status).toBe(200);
  expect((await s).status).toBe(200);
  expect((await n).status).toBe(200);
  expect(getSettings().taskId).toBe("next-task");
});

test("Reset vô hiệu cả chat và thao tác đã xếp hàng, khóa vẫn dùng được cho lượt mới", async () => {
  const { pending, release } = await blockedModel();
  const queuedChat = chat(request("chat", { text: "tối đa 9 triệu" }));
  const queuedBrief = brief(request("brief", { key: "budget_max", value: 7_000_000 }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  resetAll();
  release();
  for (const res of await Promise.all([pending, queuedChat, queuedBrief])) expect(res.status).toBe(409);
  expect(count("messages")).toBe(0);
  expect(count("brief")).toBe(0);
  expect((await chat(request("chat", { text: "tối đa 10 triệu" }))).status).toBe(200);
});

test("withTurnLock giữ epoch từ lúc xếp hàng, không thực thi callback cũ sau Reset", async () => {
  let release!: () => void, entered!: () => void;
  const seen = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  releases.push(release);
  const first = withTurnLock(async () => {
    entered();
    await gate;
  });
  await seen;
  const callback = vi.fn(async () => undefined);
  const queued = withTurnLock(callback);
  // Attach the rejection handler before releasing the queue.
  const rejected = expect(queued).rejects.toBeInstanceOf(StaleEpochError);
  resetAll();
  release();
  await first;
  await rejected;
  expect(callback).not.toHaveBeenCalled();
  expect(await withTurnLock(async () => "new")).toBe("new");
});

test("reset chốt tất cả pending, giữ lần xong và không còn token thẻ cũ sau khi tạo thẻ mới", async () => {
  db()
    .prepare("INSERT INTO calls (call_id, task_id, status, input_tokens, output_tokens) VALUES (?, ?, ?, ?, ?)")
    .run("a", "T12", "pending", 30, 300);
  db()
    .prepare("INSERT INTO calls (call_id, task_id, status, input_tokens, output_tokens) VALUES (?, ?, ?, ?, ?)")
    .run("b", "T12", "pending", 40, 600);
  db()
    .prepare(
      "INSERT INTO calls (call_id, task_id, status, input_tokens, output_tokens, usage_source) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run("c", "T12", "ok", 10, 5, "provider");
  const log = resetAll();
  expect(log.tasks[0].calls.map((c) => c.status)).toEqual(["aborted", "aborted", "ok"]);
  expect(log.tasks[0].totals).toEqual({ calls: 3, input_tokens: 80, output_tokens: 905, total_tokens: 985 });
  expect(count("calls")).toBe(0);
  // No retained card may be returned by a later turn in the new epoch.
  const reply = await (await chat(request("chat", { text: "Tìm nhà Bình Thạnh tối đa 12 triệu" }))).json();
  expect(reply.confirmation).toBeNull();
});

test("round 1: transaction Reset thất bại giữ cấu hình RAM và dữ liệu cũ", async () => {
  setModel({ baseUrl: "http://localhost:1/v1", model: "fake-model", key });
  rt().compat = { tokenParam: "max_completion_tokens", jsonMode: false };
  const controller = new AbortController();
  rt().inflight.add(controller);
  const beforeModel = { ...rt().model! },
    beforeCompat = { ...rt().compat };
  const beforeSettings = getSettings(),
    beforeCount = count("listings");
  db().exec(
    "CREATE TEMP TRIGGER fail_reset BEFORE INSERT ON listings BEGIN SELECT RAISE(ABORT, 'test rollback'); END;",
  );
  try {
    expect(() => resetAll()).toThrow();
    expect(rt().model).toEqual(beforeModel);
    expect(rt().compat).toEqual(beforeCompat);
    expect(controller.signal.aborted).toBe(true);
    expect(rt().inflight.has(controller)).toBe(true);
    expect(getSettings()).toEqual(beforeSettings);
    expect(count("listings")).toBe(beforeCount);
  } finally {
    db().exec("DROP TRIGGER fail_reset");
  }
});
