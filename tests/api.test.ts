import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GET as state } from "@/app/api/state/route";
import { GET as health } from "@/app/api/health/route";
import { GET as log } from "@/app/api/log/route";
import { GET as listing } from "@/app/api/listings/[id]/route";
import { POST as chat } from "@/app/api/chat/route";
import { POST as brief, DELETE as clearBrief } from "@/app/api/brief/route";
import { POST as confirm } from "@/app/api/confirm/route";
import { POST as dataset } from "@/app/api/dataset/route";
import { POST as settings } from "@/app/api/settings/route";
import { PUT as model, DELETE as deleteModel } from "@/app/api/model/route";
import { POST as modelTest } from "@/app/api/model/test/route";
import { POST as session } from "@/app/api/session/route";
import { POST as reset } from "@/app/api/reset/route";
import { db, resetForTest } from "@/lib/db";
import { propose } from "@/lib/confirm";
import { appState, route, type AppState } from "@/lib/http";
import { getListing, importDataset, listActive, type Listing } from "@/lib/listings";
import { getSettings, setSettings } from "@/lib/settings";
import { startFakeOpenAI } from "./helpers/fake-openai";
import sample from "../data/sample-listings.json";

const key = "test-key-not-real";
const now = "2026-12-17T09:00:00+07:00";
type Handler = (req: Request) => Promise<Response>;
const writes: [string, string, Handler][] = [
  ["/api/chat", "POST", chat],
  ["/api/brief", "POST", brief],
  ["/api/brief", "DELETE", clearBrief],
  ["/api/confirm", "POST", confirm],
  ["/api/dataset", "POST", dataset],
  ["/api/settings", "POST", settings],
  ["/api/model", "PUT", model],
  ["/api/model", "DELETE", deleteModel],
  ["/api/model/test", "POST", modelTest],
  ["/api/session", "POST", session],
  ["/api/reset", "POST", reset],
];
function req(path: string, method = "GET", data?: unknown, headers: Record<string, string> = {}) {
  return new Request(`http://localhost:3000${path}`, {
    method,
    headers: {
      host: "localhost:3000",
      ...(data === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
}
async function call(fn: Handler, path: string, method = "GET", data?: unknown) {
  const res = await fn(req(path, method, data));
  expect(res.status).toBe(200);
  return res.json();
}
const phones = sample.listings.map((x) => x.contact.phone);
function safe(value: unknown) {
  const text = JSON.stringify(value);
  for (const phone of [...phones, "0900000999"]) expect(text).not.toContain(phone);
  expect(text).not.toContain(key);
  expect(text).not.toContain("Error: ");
  expect(text).not.toMatch(/\bat (?:\w+\.)?\w+ \(/);
}
const servers: Awaited<ReturnType<typeof startFakeOpenAI>>[] = [];
beforeEach(() => {
  resetForTest();
  setSettings({ now });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

test.each(writes)("%s %s: Origin lạ hoặc Host lạ bị chặn trước mọi thay đổi", async (path, method, fn) => {
  const before = JSON.stringify(appState());
  for (const headers of [
    { origin: "https://evil.example" },
    { host: "evil.example" },
    { origin: "null" },
    { host: "localhost.evil.example" },
    { origin: "http://localhost@evil.example" },
    { host: "127.1:3000" },
    { origin: "http://127.0.0.1:99999" },
  ] as Record<string, string>[]) {
    const response = await fn(req(path, method, {}, headers));
    expect(response.status).toBe(403);
    safe(await response.json());
  }
  expect(JSON.stringify(appState())).toBe(before);
});

test.each(writes)("%s %s: localhost và 127.0.0.1 mọi cổng qua cổng bảo vệ", async (path, method, fn) => {
  for (const host of ["localhost", "127.0.0.1", "localhost:80", "127.0.0.1:65535"]) {
    const response = await fn(req(path, method, {}, { host, origin: `http://${host}` }));
    expect(response.status).not.toBe(403);
  }
});

test("Host/Origin cũng bảo vệ các route đọc, Host bắt buộc", async () => {
  for (const [path, fn] of [
    ["/api/state", state],
    ["/api/log", log],
    ["/api/health", health],
    ["/api/listings/x", listing],
  ] as const) {
    expect((await fn(req(path, "GET", undefined, { origin: "https://evil.example" }))).status).toBe(403);
    expect((await fn(new Request(`http://localhost${path}`))).status).toBe(403);
  }
});

test.each(["guest", "renter", "owner"] as const)(
  "quét mọi response với vai %s: không có số của tin khác",
  async (role) => {
    setSettings({ role, ownerId: role === "owner" ? "other-owner" : null });
    for (const home of sample.listings) safe(await call(listing, `/api/listings/${home.id}`));
    safe(await call(health, "/api/health"));
    safe(await call(state, "/api/state"));
    safe(await call(log, "/api/log"));
    safe(await call(chat, "/api/chat", "POST", { text: "Tìm nhà Bình Thạnh tối đa 12 triệu" }));
    safe(await call(brief, "/api/brief", "POST", { key: "areas", value: ["Bình Thạnh 0900000999"] }));
    safe(await call(clearBrief, "/api/brief", "DELETE", { all: true }));
    safe(await call(confirm, "/api/confirm", "POST", { action: "reissue", id: "unknown" }));
    safe(await call(dataset, "/api/dataset", "POST", { mode: "append", data: { listings: [{ id: "0900000999" }] } }));
    safe(await call(settings, "/api/settings", "POST", { role: "renter", taskId: "thử 0900000999" }));
    safe(await call(model, "/api/model", "PUT", { baseUrl: "http://localhost:1/v1", model: "fake", key }));
    safe(await call(deleteModel, "/api/model", "DELETE"));
    const fake = await startFakeOpenAI(() => Response.json({ choices: [{ message: { content: "{}" } }] }));
    servers.push(fake);
    safe(await call(modelTest, "/api/model/test", "POST", { baseUrl: fake.url, model: "fake", key }));
    safe(await call(session, "/api/session", "POST"));
    safe(await call(reset, "/api/reset", "POST"));
  },
);

test("chỉ contact.phone của đúng chủ tin được trả đầy đủ; đổi sang guest không lộ dữ liệu cũ", async () => {
  const home = {
    ...sample.listings[0],
    id: "private-home",
    title: "Căn 0900000999",
    description: "LH 0900000999",
    contact: { owner_id: "private-owner", name: "Chủ 0900000999", phone: "0900000999" },
  };
  await call(dataset, "/api/dataset", "POST", { mode: "append", data: { listings: [home] } });
  await call(settings, "/api/settings", "POST", { role: "owner", ownerId: "private-owner" });
  const own = await call(listing, "/api/listings/private-home");
  expect(own.contact.phone).toBe("0900000999");
  own.contact.phone = "";
  safe(own);
  await call(chat, "/api/chat", "POST", { text: "Tìm nhà Bình Thạnh tối đa 12 triệu, liên hệ 0900000999" });
  await call(brief, "/api/brief", "POST", { key: "commute_to", value: { place_id: null, label: "0900000999" } });
  await call(settings, "/api/settings", "POST", { role: "guest" });
  safe(await call(state, "/api/state"));
  safe(await call(listing, "/api/listings/private-home"));
  safe(await call(log, "/api/log"));
  for (const table of ["messages", "brief", "audit", "plans"]) safe(db().prepare(`SELECT * FROM ${table}`).all());
});

test("API chỉ mở số tổng đài giả cho chủ tin; JSON và báo cáo nạp đã che", async () => {
  const phone = "1800 00000009";
  const compact = "180000000009";
  const home = {
    ...sample.listings[0],
    id: "fake-hotline-home",
    description: `Liên hệ ${phone} hoặc ${compact}`,
    contact: { owner_id: "fake-hotline-owner", name: `Chủ ${compact}`, phone },
  };
  const report = await call(dataset, "/api/dataset", "POST", {
    mode: "append",
    data: { listings: [home, { ...home, id: `invalid-${compact}` }] },
  });
  expect(report.skipped).toMatchObject([{ id: "invalid-180****009" }]);
  expect(JSON.stringify(report)).not.toContain(compact);
  for (const role of ["renter", "guest", "owner"] as const) {
    await call(settings, "/api/settings", "POST", { role, ownerId: sample.listings[0].contact.owner_id });
    const hidden = await call(listing, "/api/listings/fake-hotline-home");
    expect(hidden.contact.phone).toBe("180****009");
    expect(hidden.description).toBe("Liên hệ 180****009 hoặc 180****009");
    expect(hidden.contact.name).toBe("Chủ 180****009");
  }
  await call(settings, "/api/settings", "POST", { role: "owner", ownerId: home.contact.owner_id });
  const own = await call(listing, "/api/listings/fake-hotline-home");
  expect(own.contact.phone).toBe(phone);
  expect(own.description).toBe("Liên hệ 180****009 hoặc 180****009");
});

const invalid: [string, Handler, unknown, string?][] = [
  ["/api/chat", chat, { text: "" }],
  ["/api/chat", chat, { text: "x".repeat(2001) }],
  ["/api/chat", chat, { text: "hello", choice: {} }],
  ["/api/chat", chat, { choice: { type: "brief", ops: [{ op: "add", key: "pets", value: "cat" }] } }],
  ["/api/brief", brief, { key: "budget_max", value: "10 triệu" }],
  ["/api/brief", brief, { key: "budget_max", value: -1 }],
  ["/api/brief", brief, { key: "areas", value: [] }],
  ["/api/brief", clearBrief, { all: false }, "DELETE"],
  ["/api/confirm", confirm, { action: "confirm", id: "x" }],
  ["/api/confirm", confirm, { action: "edit", id: "x", token: "fake", params: {} }],
  ["/api/settings", settings, { role: "admin" }],
  ["/api/settings", settings, { role: "owner", ownerId: "missing" }],
  ["/api/settings", settings, { now: "not-a-date" }],
  ["/api/settings", settings, { sessionId: "x" }],
  ["/api/dataset", dataset, { mode: "replace", data: {} }],
  ["/api/dataset", dataset, { mode: "replace", data: { listings: [{ id: "bad" }] } }],
  ["/api/model", model, { baseUrl: "file:///tmp", model: "fake", key }, "PUT"],
  ["/api/model", model, { baseUrl: "http://localhost", model: key, key }, "PUT"],
  ["/api/model/test", modelTest, { baseUrl: "file:///tmp", model: "fake", key }],
  ["/api/model/test", modelTest, {}],
];
test.each(invalid)("body sai %s → 400 tiếng Việt, state giữ nguyên", async (path, fn, data, method = "POST") => {
  const before = JSON.stringify(appState());
  const res = await fn(req(path, method, data));
  expect(res.status).toBe(400);
  const error = await res.json();
  expect(error).toEqual({ error: expect.any(String) });
  expect(error.error).toMatch(/[à-ỹ]/u);
  safe(error);
  expect(JSON.stringify(appState())).toBe(before);
});

test("JSON hỏng và stream vượt 5 MB → không thay dữ liệu, Content-Length không thể lách giới hạn", async () => {
  const before = JSON.stringify(appState());
  const malformed = await chat(
    new Request("http://localhost/api/chat", { method: "POST", headers: { host: "localhost" }, body: "{" }),
  );
  expect(malformed.status).toBe(400);
  safe(await malformed.json());
  const oversized = await dataset(
    req(
      "/api/dataset",
      "POST",
      { mode: "replace", data: { listings: [], padding: "a".repeat(5 * 1024 * 1024) } },
      { "content-length": "1" },
    ),
  );
  expect(oversized.status).toBe(413);
  safe(await oversized.json());
  expect(JSON.stringify(appState())).toBe(before);
});

test("mọi lỗi chỉ có thông báo an toàn, không stack, không key, không console", async () => {
  const spies = [vi.spyOn(console, "error"), vi.spyOn(console, "log"), vi.spyOn(console, "warn")];
  const fake = await startFakeOpenAI(() => Response.json({ error: { message: `${key} 0900000999` } }, { status: 401 }));
  servers.push(fake);
  safe(await call(model, "/api/model", "PUT", { baseUrl: fake.url, model: "fake", key }));
  safe(await call(settings, "/api/settings", "POST", { taskId: `task ${key} 0900000999` }));
  safe(await call(modelTest, "/api/model/test", "POST", { baseUrl: fake.url, model: "fake", key }));
  expect(fake.requests).toHaveLength(1);
  const failure = await route(async () => {
    throw new Error(`${key} 0900000999`);
  })(req("/api/failure"));
  expect(failure.status).toBe(500);
  safe(await failure.json());
  safe(await call(state, "/api/state"));
  safe(await call(log, "/api/log"));
  safe(await call(deleteModel, "/api/model", "DELETE"));
  safe(await call(state, "/api/state"));
  safe(await call(reset, "/api/reset", "POST"));
  for (const spy of spies) expect(spy).not.toHaveBeenCalled();
});

test("AppState: lịch sử đúng phiên, plan mới nhất, token thẻ bị bỏ; reissue chạy lại đúng tham số", async () => {
  const reply = await call(chat, "/api/chat", "POST", { text: "Tìm nhà Bình Thạnh tối đa 12 triệu" });
  const home = listActive()[0];
  const card = propose({ action: "send_message", listing_id: home.id, body: "Xin xem nhà 0900000999" }, null);
  if ("deny" in card) throw new Error("Không tạo được thẻ thử");
  const current = getSettings();
  db()
    .prepare("INSERT INTO messages (id, session_id, turn, role, json) VALUES (?, ?, ?, ?, ?)")
    .run("card-history", current.sessionId, 2, "assistant", JSON.stringify({ ...reply, confirmation: card }));
  const s = (await call(state, "/api/state")) as AppState;
  expect(s.plan?.plan.plan_id).toBeTruthy();
  expect(s.messages).toHaveLength(3);
  expect(s.messages[0]).toMatchObject({ role: "user", reply: null });
  expect(s.messages.at(-1)?.reply?.confirmation).not.toHaveProperty("token");
  expect(s.pending).toEqual([{ id: card.id, params: card.params }]);
  const renewed = await call(confirm, "/api/confirm", "POST", { id: card.id, action: "reissue" });
  expect(renewed.result.params).toEqual(card.params);
  expect(renewed.result.token).not.toBe(card.token);
  const committed = await call(confirm, "/api/confirm", "POST", {
    id: card.id,
    token: renewed.result.token,
    action: "confirm",
  });
  expect(committed.result.ok).toBe(true);
  expect(db().prepare("SELECT COUNT(*) AS n FROM sent_messages").get()).toEqual({ n: 1 });
  await call(session, "/api/session", "POST");
  expect((await call(state, "/api/state")).messages).toEqual([]);
  expect((await call(state, "/api/state")).plan).toBeNull();
});

test("token tổng theo task, turn và agent cộng cả lần lỗi, cached token và ước lượng", async () => {
  const fake = await startFakeOpenAI((_, i) =>
    i
      ? Response.json({ error: key }, { status: 429 })
      : Response.json({
          choices: [{ message: { content: "{}" } }],
          usage: { prompt_tokens: 40, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 8 } },
        }),
  );
  servers.push(fake);
  await call(model, "/api/model", "PUT", { baseUrl: fake.url, model: "fake", key });
  await call(settings, "/api/settings", "POST", { taskId: "__proto__" });
  await call(modelTest, "/api/model/test", "POST", { baseUrl: fake.url, model: "fake", key });
  await call(modelTest, "/api/model/test", "POST", { baseUrl: fake.url, model: "fake", key });
  const s = (await call(state, "/api/state")) as AppState;
  const sums = [s.tokens.by_task["__proto__"], s.tokens.by_turn["0"], s.tokens.by_agent.connection];
  for (const sum of sums)
    expect(sum).toMatchObject({ calls: 2, cached_input_tokens: 8, output_tokens: 10, estimated: true });
  expect(sums[0].total_tokens).toBe(sums[0].input_tokens + 10);
  expect(fake.requests).toHaveLength(2);
});

test("phiên mới giữ brief renter, xóa brief guest, chat trống", async () => {
  for (const role of ["renter", "guest"] as const) {
    await call(settings, "/api/settings", "POST", { role });
    await call(brief, "/api/brief", "POST", { key: "budget_max", value: 10_000_000 });
    await call(chat, "/api/chat", "POST", { text: "Xin chào" });
    const before = getSettings();
    await call(session, "/api/session", "POST");
    const s = (await call(state, "/api/state")) as AppState;
    expect(s.settings.sessionId).not.toBe(before.sessionId);
    expect(s.messages).toEqual([]);
    expect(s.brief.budget_max.value).toBe(role === "renter" ? 10_000_000 : null);
    if (role === "guest")
      expect(db().prepare("SELECT * FROM brief WHERE user_id = ?").all(`guest:${before.sessionId}`)).toEqual([]);
  }
});

test("sửa và xóa từng tiêu chí, nạp dữ liệu hợp lệ; tin không có → 404", async () => {
  expect(await call(brief, "/api/brief", "POST", { key: "bedrooms", value: { op: "eq", n: 2 } })).toMatchObject({
    bedrooms: { status: "confirmed", value: { op: "eq", n: 2 } },
  });
  expect(await call(clearBrief, "/api/brief", "DELETE", { key: "bedrooms" })).toMatchObject({
    bedrooms: { status: "missing", value: null },
  });
  const home = getListing(sample.listings[0].id)! as Listing;
  expect(await call(dataset, "/api/dataset", "POST", { mode: "replace", data: { listings: [home] } })).toMatchObject({
    ok: true,
    added: 1,
  });
  expect((await listing(req("/api/listings/missing"))).status).toBe(404);
});

test("round 1: URL bind 0.0.0.0 chấp nhận Host localhost, Host thiếu hoặc lạ bị chặn", async () => {
  const response = await health(new Request("http://0.0.0.0:3000/api/health", { headers: { host: "localhost:3000" } }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
  for (const headers of [{}, { host: "0.0.0.0:3000" }, { host: "evil.example" }] as Record<string, string>[]) {
    const denied = await health(new Request("http://localhost:3000/api/health", { headers }));
    expect(denied.status).toBe(403);
  }
});

test("round 1: request ghi đầu tiên nạp mẫu một lần, giữ import rỗng khi mở lại DB", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const directory = mkdtempSync(join(tmpdir(), "gofind-api-seed-"));
  const holder = globalThis as typeof globalThis & { __gofindDatabase?: ReturnType<typeof db> };
  const original = holder.__gofindDatabase,
    oldDirectory = process.env.DATA_DIR;
  try {
    delete holder.__gofindDatabase;
    process.env.DATA_DIR = directory;
    await call(settings, "/api/settings", "POST", { taskId: "first-write" });
    expect(listActive()).toHaveLength(sample.listings.filter((l) => l.status === "active").length);
    await call(dataset, "/api/dataset", "POST", { mode: "replace", data: { listings: [] } });
    db().close();
    delete holder.__gofindDatabase;
    expect(listActive()).toEqual([]);
    expect((await call(state, "/api/state")).owners).toEqual([]);
  } finally {
    holder.__gofindDatabase?.close();
    holder.__gofindDatabase = original;
    if (oldDirectory === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = oldDirectory;
    rmSync(directory, { recursive: true, force: true });
  }
});

test("round 1: GET state không tự ghi lại mẫu trong DB đã mở", async () => {
  db().exec("DELETE FROM listings; DELETE FROM places; DELETE FROM kv;");
  const result = await call(state, "/api/state");
  expect(result.owners).toEqual([]);
  expect(listActive()).toEqual([]);
});

test.each([200, 401])("round 1: model/test dùng body cấu hình và trả ok/message với HTTP model %i", async (status) => {
  const fake = await startFakeOpenAI(() =>
    status === 200
      ? Response.json({ choices: [{ message: { content: "{}" } }] })
      : Response.json({ error: { message: key } }, { status }),
  );
  servers.push(fake);
  const result = await call(modelTest, "/api/model/test", "POST", { baseUrl: fake.url, model: "probe-model", key });
  expect(fake.requests).toHaveLength(1);
  expect(fake.requests[0].body.model).toBe("probe-model");
  expect(fake.requests[0].headers.get("authorization")).toBe(`Bearer ${key}`);
  expect(result).toMatchObject({
    configured: true,
    baseUrl: fake.url,
    model: "probe-model",
    hasKey: true,
    ok: status === 200,
    message: expect.any(String),
  });
  expect(result.message).toMatch(/[à-ỹ]/u);
  safe(result);
});

test("round 1: ownerId null được giữ khi đổi vai; owner thiếu ID bị từ chối", async () => {
  const ownerId = sample.listings[0].contact.owner_id;
  await call(settings, "/api/settings", "POST", { role: "owner", ownerId });
  const denied = await settings(req("/api/settings", "POST", { ownerId: null }));
  expect(denied.status).toBe(400);
  expect(getSettings().ownerId).toBe(ownerId);
  const cleared = await call(settings, "/api/settings", "POST", { role: "renter", ownerId: null });
  expect(cleared.ownerId).toBeNull();
  expect(getSettings().ownerId).toBeNull();
});

test("round 1: mã tin có percent encoding sai trả 4xx JSON tiếng Việt", async () => {
  const result = await listing(req("/api/listings/%E0"));
  expect(result.status).toBeGreaterThanOrEqual(400);
  expect(result.status).toBeLessThan(500);
  const error = await result.json();
  expect(error).toEqual({ error: expect.any(String) });
  expect(error.error).toMatch(/[à-ỹ]/u);
  safe(error);
});

function referenceHomes() {
  expect(
    importDataset(
      {
        listings: [1, 2, 3, 4].map((i) => ({
          ...sample.listings[0],
          id: `reference-home-${i}`,
          title: `Căn thử ${i}`,
          area: "Bình Thạnh",
          lat: 10.8 + i / 100,
          price_vnd: (8 + i) * 1_000_000,
          price_updated_at: "2026-12-16",
          viewing_slots: ["2026-12-19T10:00:00+07:00", "2026-12-19T15:00:00+07:00"],
        })),
      },
      "replace",
    ).ok,
  ).toBe(true);
}

test.each(["mock", "model"] as const)("round 1: tìm và nhắc căn thứ 5 phải hỏi chọn căn, chế độ %s", async (mode) => {
  referenceHomes();
  if (mode === "model") {
    const fake = await startFakeOpenAI(() =>
      Response.json({
        choices: [
          { message: { content: JSON.stringify({ ops: [], steps: ["search", "book_viewing"], unclear: [] }) } },
        ],
      }),
    );
    servers.push(fake);
    await call(model, "/api/model", "PUT", { baseUrl: fake.url, model: "fake", key });
  }
  await call(brief, "/api/brief", "POST", { key: "areas", value: ["Bình Thạnh"] });
  await call(brief, "/api/brief", "POST", { key: "budget_max", value: 12_000_000 });
  const result = await call(chat, "/api/chat", "POST", {
    text: "Tìm nhà Bình Thạnh tối đa 12 triệu và đặt lịch xem căn thứ 5 thứ 7 này",
  });
  expect(result.question).toMatch(/chọn căn nào/i);
  expect(result.confirmation).toBeNull();
  expect(result.quick).toHaveLength(3);
  expect(result.quick.every((q: { choice: { type: string } }) => q.choice.type === "pick")).toBe(true);
  expect(db().prepare("SELECT * FROM confirmations").all()).toEqual([]);
});

test.each(["tốt nhất", "thứ 1", "thứ 2", "thứ 3"])(
  "round 1: tìm và đặt lịch căn %s dùng đúng hạng mới",
  async (reference) => {
    referenceHomes();
    const result = await call(chat, "/api/chat", "POST", {
      text: `Tìm nhà Bình Thạnh tối đa 12 triệu và đặt lịch xem căn ${reference} thứ 7 này`,
    });
    expect(result.cards).toHaveLength(3);
    const index = reference === "tốt nhất" ? 0 : Number(reference.slice(-1)) - 1;
    const ids = result.confirmation
      ? [result.confirmation.params.listing_id]
      : result.quick
          .filter((q: { choice: { type: string } }) => q.choice.type === "slot")
          .map((q: { choice: { listing_id: string } }) => q.choice.listing_id);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids)).toEqual(new Set([result.cards[index].listing_id]));
  },
);

test("round 1: tham chiếu ngoài danh sách trong yêu cầu tìm và viết lại nháp cũng phải hỏi", async () => {
  referenceHomes();
  await call(brief, "/api/brief", "POST", { key: "areas", value: ["Bình Thạnh"] });
  await call(brief, "/api/brief", "POST", { key: "budget_max", value: 12_000_000 });
  const fake = await startFakeOpenAI(() =>
    Response.json({
      choices: [
        { message: { content: JSON.stringify({ ops: [], steps: ["search", "custom_message"], unclear: [] }) } },
      ],
    }),
  );
  servers.push(fake);
  await call(model, "/api/model", "PUT", { baseUrl: fake.url, model: "fake", key });
  const result = await call(chat, "/api/chat", "POST", {
    text: "Tìm nhà Bình Thạnh và viết lại nháp cho căn thứ 5 thật thân mật",
  });
  expect(result.question).toMatch(/chọn căn nào/i);
  expect(result.draft).toBeNull();
  expect(fake.requests).toHaveLength(1);
});

test("regression: viết thân mật hơn kèm giờ khi chờ chọn lịch vẫn gọi composer", async () => {
  referenceHomes();
  const initial = await call(chat, "/api/chat", "POST", {
    text: "Tìm nhà Bình Thạnh tối đa 12 triệu, đặt lịch xem thứ 7 này và soạn tin nhắn",
  });
  expect((await call(state, "/api/state")).plan.state.waiting.input).toBe("slot");
  expect(initial.draft).toBeTruthy();
  expect(initial.confirmation).toBeNull();
  const fake = await startFakeOpenAI((request) =>
    Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify(
              request.body.messages[0].content.includes("ba ô")
                ? { template: "Chào {{ten_chu}} nha, cho mình xem {{tin_dang}} lúc {{thoi_gian}} nhé!" }
                : { ops: [], steps: ["custom_message"], unclear: [] },
            ),
          },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 40, completion_tokens: 40 },
    }),
  );
  servers.push(fake);
  await call(model, "/api/model", "PUT", { baseUrl: fake.url, model: "fake", key });
  const rewritten = await call(chat, "/api/chat", "POST", { text: "viết thân mật hơn, hẹn 15h thứ 7" });
  const calls = db().prepare("SELECT agent FROM calls ORDER BY rowid").all() as { agent: string }[];
  expect(calls.map((c) => c.agent)).toEqual(["planner", "composer"]);
  expect(fake.requests).toHaveLength(2);
  expect(rewritten.draft).toContain("nha, cho mình xem");
  expect(rewritten.draft).not.toBe(initial.draft);
  expect(db().prepare("SELECT * FROM bookings").all()).toEqual([]);
});
