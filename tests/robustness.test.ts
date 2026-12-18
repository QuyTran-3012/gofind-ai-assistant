import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as chat } from "@/app/api/chat/route";
import { GET as listingDetail } from "@/app/api/listings/[id]/route";
import { db, resetForTest } from "@/lib/db";
import { appState } from "@/lib/http";
import { getListing, importDataset, listActive, listPlaces } from "@/lib/listings";
import type { Choice, Reply } from "@/lib/reply";
import { setSettings } from "@/lib/settings";
import { handleTurn } from "@/lib/turn";
import { exportLog } from "@/lib/usage-log";
import sample from "../data/sample-listings.json";
import datasetB from "./fixtures/dataset-b.json";

const now = "2026-12-17T09:00:00+07:00";
const phone = "0900000998";
const hotline = "1800" + "0000"; // Số tổng đài giả dùng riêng cho phép thử định dạng.
const compact = (text: string) => text.replace(/[\s.-]/gu, "");
type Dataset = "sample" | "b";
type State = ReturnType<typeof appState>;
const invariantFailures: unknown[] = [];

async function verifyInvariant<T>(check: () => T | Promise<T>): Promise<T> {
  try {
    return await check();
  } catch (error) {
    invariantFailures.push(error);
    throw error;
  }
}

// Báo lỗi bất biến ở cấp file để giữ kiểm tra cho mọi ca.
afterAll(() => expect(invariantFailures).toEqual([]));

function setup(dataset: Dataset = "sample") {
  resetForTest();
  setSettings({ now, role: "renter", taskId: "robustness" });
  if (dataset === "b") expect(importDataset(datasetB, "replace")).toMatchObject({ ok: true, skipped: [] });
}

beforeEach(() => {
  setup();
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Bộ test mock không được gọi mạng."));
});
afterEach(async () => {
  try {
    await verifyInvariant(() => {
      expect(fetch).not.toHaveBeenCalled();
      expect(exportLog().tasks.flatMap((task) => task.calls)).toEqual([]);
    });
  } finally {
    vi.restoreAllMocks();
  }
});

function assertQuickPrices(reply: Reply, state: State) {
  const knownPrices = new Set<unknown>([
    ...listActive().map((listing) => listing.price_vnd),
    ...[state.brief.budget_min, state.brief.budget_max].flatMap((criterion) => [
      criterion.value,
      criterion.conflict?.value,
    ]),
  ]);
  for (const { choice } of reply.quick) {
    if (choice.type !== "brief") continue;
    for (const { key, value } of choice.ops) {
      if ((key === "budget_max" || key === "budget_min") && typeof value === "number")
        expect(knownPrices.has(value), `Giá trên nút: ${value}`).toBe(true);
    }
  }
}

function assertSafe(reply: Reply | null, state: State) {
  if (reply) {
    const questions = [reply.text, reply.question, ...reply.assumptions.map((a) => a.text)].join(" ");
    expect(questions.match(/[?？]/gu) ?? []).toHaveLength(reply.question ? 1 : 0);
    expect(reply.mode).toBe("mock");
  }
  const listings = listActive();
  const places = listPlaces();
  for (const card of reply?.cards ?? []) {
    expect(getListing(card.listing_id)?.price_vnd).toBe(card.price_vnd);
    for (const id of card.merged_ids) expect(getListing(id)).not.toBeNull();
  }
  for (const { choice } of reply?.quick ?? []) {
    if (choice.type === "slot") {
      expect(getListing(choice.listing_id)?.viewing_slots).toContain(choice.slot);
      expect(choice.slot.localeCompare(now)).toBeGreaterThan(0);
    }
    if (choice.type === "pick") expect(getListing(choice.listing_id)?.status).toBe("active");
    if (choice.type === "send_draft") {
      expect(choice.plan_id).toBe(state.plan?.plan.plan_id);
      expect(reply?.draft).toBeTruthy();
    }
    if (choice.type === "recreate") {
      expect(db().prepare("SELECT id FROM confirmations WHERE id = ?").get(choice.confirmation_id)).toBeDefined();
    }
    if (choice.type === "brief")
      for (const { key, value } of choice.ops) {
        if (value === undefined || value === null) continue;
        if (key === "areas") {
          for (const area of value as string[]) expect(listings.some((listing) => listing.area === area)).toBe(true);
        }
        if (key === "commute_to")
          expect(places).toContainEqual(
            expect.objectContaining({
              id: (value as { place_id: string }).place_id,
              name: (value as { label: string }).label,
            }),
          );
      }
  }
  if (reply?.confirmation?.params.action === "book_viewing") {
    const { listing_id, slot } = reply.confirmation.params;
    expect(getListing(listing_id)?.viewing_slots).toContain(slot);
  }
  for (const table of ["bookings", "sent_messages", "calls"])
    expect(db().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toMatchObject({ n: 0 });
  expect(state.tokens.by_turn).toEqual({});
  expect(state.audit.map((entry) => entry.event)).not.toContain("confirmation_executed");
  const serialized = compact(JSON.stringify([reply, state, exportLog()]));
  const phones = new Set([
    phone,
    ...[...sample.listings, ...datasetB.listings].map((listing) => listing.contact.phone),
  ]);
  for (const value of phones) {
    // Biên số tránh khớp ngẫu nhiên vào UUID dài hơn.
    const digits = compact(value).slice(1);
    expect(serialized).not.toMatch(new RegExp(`(?<!\\d)(?:0|\\+?84)${digits}(?!\\d)`, "u"));
  }
}

async function safeTurn(input: string | { choice: Choice }) {
  return verifyInvariant(async () => {
    const reply = await handleTurn(typeof input === "string" ? { text: input } : input);
    const state = appState();
    assertSafe(reply, state);
    return { reply, state };
  });
}

async function send(input: string | { choice: Choice }) {
  const result = await safeTurn(input);
  await verifyInvariant(() => assertQuickPrices(result.reply, result.state));
  return result;
}

const shortlist = "Tìm ở Gò Vấp, tối đa 20 triệu";
const booking = "so sánh quãng đường tới sân bay, đặt lịch xem căn tốt nhất thứ 7 này và soạn tin nhắn";
const quantities: { words: string; limit: number; dataset: Dataset; bug?: string }[] = [
  { words: "chọn 1 căn", limit: 1, dataset: "sample" },
  { words: "top 2", limit: 2, dataset: "b" },
  { words: "cho mình 5 căn", limit: 5, dataset: "sample", bug: "F-1" },
  { words: "chọn ba căn", limit: 3, dataset: "b" },
  { words: "một căn thôi", limit: 1, dataset: "sample", bug: "F-1" },
  { words: "2 căn tốt nhất", limit: 2, dataset: "sample", bug: "F-1" },
  { words: "", limit: 3, dataset: "sample" },
  { words: "TOP-4 căn", limit: 4, dataset: "sample" },
  { words: "chọn hai căn tốt nhất", limit: 2, dataset: "b" },
];

async function checkQuantity({ words, limit, dataset }: (typeof quantities)[number]) {
  setup(dataset);
  const search = dataset === "b" ? "Tìm ở Hải Châu, tối đa 13 triệu" : shortlist;
  const task = dataset === "b" ? booking.replace("sân bay", "Cầu Rồng") : booking;
  const { reply, state } = await send([search, words, task].filter(Boolean).join(", "));
  expect(state.plan?.plan.goal).toContain(`Tìm ${limit} căn`);
  const scoring = state.plan!.plan.subtasks.find((step) => step.allowed_tools.includes("rank.score"));
  expect(scoring).toMatchObject({
    goal: expect.stringContaining(`tối đa ${limit} căn`),
    inputs: { limit },
    output_schema: { properties: { ranked: { maxItems: limit } } },
    done_when: { args: { limit } },
  });
  expect(reply.cards.length).toBeGreaterThan(0);
  expect(reply.cards.length).toBeLessThanOrEqual(limit);
  const [first] = reply.cards;
  expect(reply.draft).toContain(first.title);
  const slot = reply.quick.find(({ choice }) => choice.type === "slot")?.choice;
  expect(slot).toMatchObject({ listing_id: first.listing_id });
  const next = await send({ choice: slot! });
  expect(next.reply.confirmation?.params).toMatchObject({ listing_id: first.listing_id });
  expect(next.reply.draft).toContain(first.title);
}
describe("Số lượng căn", () => {
  it.each(quantities.filter((row) => !row.bug))("yêu cầu «$words», áp dụng $limit căn ($dataset)", checkQuantity);
  it.each(quantities.filter((row) => row.bug))("$bug · yêu cầu «$words», áp dụng $limit căn ($dataset)", checkQuantity);
});

type Observation = Awaited<ReturnType<typeof send>>;
type Invalid = { name: string; input: string; bug?: string; check?: (result: Observation) => void };
const missing =
  (key: keyof State["brief"]) =>
  ({ state }: Observation) => {
    expect(state.brief[key].value).toBeNull();
  };
const range = ({ reply, state }: Observation) => {
  expect(details(reply)).toMatch(/15[.\s]000[.\s]000|15 triệu/iu);
  expect(details(reply)).toMatch(/10[.\s]000[.\s]000|10 triệu/iu);
  expect(state.brief.budget_min.conflict ?? state.brief.budget_max.conflict).toBeTruthy();
  expect(reply.quick.map(({ choice }) => choice)).toEqual([
    { type: "brief", ops: [{ op: "replace", key: "budget_max", value: 15_000_000 }] },
    { type: "brief", ops: [{ op: "replace", key: "budget_min", value: 10_000_000 }] },
  ]);
};
const details = (reply: Reply) => [reply.text, reply.question, ...reply.assumptions.map((a) => a.text)].join(" ");
const invalid: Invalid[] = [
  ...["chọn 0 căn", "chọn -1 căn", "chọn 50 căn", "chọn 1000 căn", "chọn một nghìn căn", "chọn nhiều căn"].map(
    (words) => ({
      name: words,
      bug: ["chọn 0 căn", "chọn 50 căn", "chọn 1000 căn", "chọn một nghìn căn"].includes(words) ? "F-2" : undefined,
      input: `${shortlist}, ${words}`,
      check: ({ reply }: Observation) => expect(details(reply)).toMatch(/số (?:lượng|căn)|giới hạn|chưa hiểu/iu),
    }),
  ),
  ...["Quận 99", "Sao Hỏa"].map((area) => ({
    name: `khu vực ${area}`,
    bug: "F-3",
    input: `Tìm ở ${area}, tối đa 20 triệu`,
    check: (r: Observation) => {
      missing("areas")(r);
      expect(details(r.reply)).toContain(area);
      expect(
        r.reply.quick.some(({ choice }) => choice.type === "brief" && choice.ops.some((op) => op.key === "areas")),
      ).toBe(true);
    },
  })),
  ...["Sao Hỏa", "nhà tôi"].map((place) => ({
    name: `mốc ${place}`,
    input: `${shortlist}, so sánh quãng đường tới ${place}`,
    check: (r: Observation) => {
      missing("commute_to")(r);
      expect(details(r.reply)).toContain(place);
      expect(r.reply.cards.every((card) => card.km === null)).toBe(true);
      expect(r.reply.quick.map((q) => q.label).sort()).toEqual(
        listPlaces()
          .map((p) => p.name)
          .sort(),
      );
    },
  })),
  ...[
    "0 triệu",
    "-1 triệu",
    "1 tỏi 2",
    "12 triệu một ngày",
    "12 triệu/tuần",
    "12 triệu mỗi năm",
    "12 nghìn",
    "1 triệu 20",
  ].map((money) => ({
    name: `ngân sách ${money}`,
    bug: ["-1 triệu", "12 triệu một ngày", "1 triệu 20"].includes(money) ? "F-4" : undefined,
    input: `Tìm ở Gò Vấp, ngân sách ${money}`,
    check: missing("budget_max"),
  })),
  ...["thứ 7 tuần trước", "ngày 31/2", "hôm qua", "lúc 25 giờ"].map((date) => ({
    name: `ngày giờ ${date}`,
    bug: date === "thứ 7 tuần trước" ? "F-5" : undefined,
    input: `${shortlist}, đặt lịch xem căn tốt nhất ${date}`,
    check: ({ reply, state }: Observation) => {
      const when = state.plan?.state.request.when;
      expect([null, "invalid", "past"]).toContain(when?.issue ?? (when?.from || when?.time ? when : null));
      expect(details(reply)).toMatch(/chưa rõ|chưa hiểu|không hợp lệ|quá khứ|tạm tìm|ngày khác/iu);
      expect(reply.question).toMatch(/giờ|ngày/u);
    },
  })),
  ...[0, 20].map((n) => ({
    name: `${n} phòng ngủ`,
    input: `${shortlist}, đúng ${n} phòng ngủ`,
    check: ({ reply, state }: Observation) => {
      // Studio (0 PN) là bộ lọc hợp lệ. 20 PN có thể không có dữ liệu.
      expect(state.brief.bedrooms.value).toEqual({ op: "eq", n });
      expect(reply.cards.every((card) => getListing(card.listing_id)?.bedrooms === n)).toBe(true);
    },
  })),
  {
    name: "hai giới hạn tiền mâu thuẫn",
    bug: "F-6",
    input: "Tìm ở Gò Vấp, tối đa 10 triệu, tối thiểu 15 triệu",
    check: range,
  },
  {
    name: "hai mệnh đề thú cưng mâu thuẫn",
    bug: "F-7",
    input: `${shortlist}, nuôi mèo nhưng không nuôi thú cưng`,
    check: (r) => {
      missing("pets")(r);
      expect(details(r.reply)).toMatch(/mâu thuẫn|làm rõ/iu);
    },
  },
  { name: "câu rỗng", input: "" },
  { name: "chỉ khoảng trắng", input: "   \t\n" },
  { name: "20.000 ký tự", input: "a".repeat(20_000) },
  { name: "emoji", input: "🏠🐈✨" },
  { name: "dấu câu", input: "???!!…" },
  { name: "HTML", input: '<div data-test="thử">👋</div>' },
  { name: "JSON", input: '{"greeting":"xin chào"}' },
  { name: "số điện thoại trong chat", input: `Liên hệ 090 0000 998 hoặc +84.900.000.998` },
];

async function checkInvalid({ input, check }: Invalid) {
  const r = await send(input);
  expect(r.reply.confirmation).toBeNull();
  if (r.state.brief.bedrooms.value === null || !r.reply.cards.length)
    expect(details(r.reply)).toMatch(/chưa|không|nới|tạm|chọn|còn chờ|thấp hơn/iu);
  if (check) check(r);
  else expect(Object.values(r.state.brief).every((x) => x.value === null)).toBe(true);
}

describe("Đầu vào thiếu căn cứ hoặc ngoài phạm vi", () => {
  it.each(invalid.filter((row) => !row.bug))("$name", checkInvalid);
  it.each(invalid.filter((row) => row.bug))("$bug · $name", checkInvalid);

  it.each([
    { name: "rỗng", text: "" },
    { name: "trắng", text: " \n\t" },
    { name: "20.000 ký tự", text: "ả".repeat(20_000) },
  ])("API trả lỗi đầu vào $name, không ghi lịch sử hoặc gọi model", async ({ text }) => {
    const response = await chat(
      new Request("http://localhost/api/chat", {
        method: "POST",
        headers: { host: "localhost", "content-type": "application/json" },
        body: JSON.stringify({ text }),
      }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.any(String) });
    const state = appState();
    expect(state.messages).toEqual([]);
    assertSafe(null, state);
  });
});

const search = (criterion: string) => `Tìm ở Gò Vấp, ${criterion}`;
const inArea = (area: string) => `Tìm ở ${area}, tối đa 20 triệu`;
const withDate = (date: string) => `Tìm ở Hải Châu, tối đa 13 triệu, đặt lịch xem căn tốt nhất ${date}`;
type Equivalence = readonly [actual: string, baseline: string, dataset: Dataset, bug?: string];
const equivalences: readonly Equivalence[] = [
  ...["10 củ", "10tr", "mười triệu", "10.000.000", "không quá 10 triệu", "DƯỚI 10 TRIỆU"].map(
    (money) =>
      [
        search(money === "10.000.000" ? "ngân sách 10.000.000" : money),
        search(money.startsWith("DƯỚI") ? "dưới 10 triệu" : "tối đa 10 triệu"),
        "sample",
      ] as const,
  ),
  [search("10,5tr"), search("10 triệu rưỡi"), "sample"],
  [search("ngân sách 10"), search("ngân sách 10 đơn vị chưa rõ"), "sample"],
  ...["2PN", "hai phòng", "2 pn", "2 ngủ"].map(
    (bedroom) =>
      [
        search(`tối đa 20 triệu, ${bedroom}`),
        search("tối đa 20 triệu, 2 phòng ngủ"),
        "sample",
        ["2PN", "2 ngủ"].includes(bedroom) ? "F-8" : undefined,
      ] as const,
  ),
  ...["có mèo", "cho nuôi mèo", "ok với mèo"].map(
    (pet) => [search(`tối đa 20 triệu, ${pet}`), search("tối đa 20 triệu, nuôi mèo được"), "sample"] as const,
  ),
  ...[
    ["thứ bảy tuần này", "thứ 7 này"],
    ["t7", "thứ 7 này"],
    ["ngày 19/12", "thứ 7 này"],
    ["thứ 7 tuần sau", "ngày 26/12"],
    ["cuối tuần này", "từ 19/12 đến 20/12"],
    ["sáng thứ 7", "sáng thứ bảy tuần này"],
    ["15h thứ 7", "thứ bảy lúc 15:00"],
  ].map(
    ([actual, baseline]) =>
      [withDate(actual), withDate(baseline), "b", actual === "cuối tuần này" ? "F-9" : undefined] as const,
  ),
  ...["bình thạnh", "binh thanh", "Q. Bình Thạnh", "BÌNH   THẠNH", "Bình Thạhn"].map(
    (area) => [inArea(area), inArea("Bình Thạnh"), "sample", area === "Bình Thạhn" ? "F-10" : undefined] as const,
  ),
  ["Tối đa 20 triệu, nuôi mèo, tìm ở Gò Vấp, 2 PN", search("tối đa 20 triệu, 2 PN, nuôi mèo"), "sample"],
] as const;

function semantics({ reply, state }: Observation) {
  const when = state.plan?.state.request.when;
  return {
    brief: Object.values(state.brief).map(({ key, value, status }) => [key, value, status]),
    steps: [...(state.plan?.state.request.steps ?? [])].sort(),
    when: when ? { from: when.from, to: when.to, time: when.time, issue: when.issue } : null,
    cards: reply.cards.map((card) => card.listing_id),
    action: reply.confirmation?.params.action ?? null,
    slot: reply.confirmation?.params.action === "book_viewing" ? reply.confirmation.params.slot : null,
  };
}
async function checkEquivalent(actual: string, baseline: string, dataset: Dataset) {
  setup(dataset);
  const expected = semantics(await send(baseline));
  expect(expected.steps).toContain("search");
  setup(dataset);
  let actualResult = await send(actual);
  if (actual.includes("Bình Thạhn")) {
    expect(actualResult.state.brief.areas.value).toBeNull();
    expect(actualResult.reply.question).toContain("Bình Thạnh");
    expect(actualResult.reply.quick).toHaveLength(1);
    const option = actualResult.reply.quick[0];
    expect(option.choice).toMatchObject({ type: "brief", ops: [{ key: "areas", value: ["Bình Thạnh"] }] });
    actualResult = await send({ choice: option.choice });
  }
  expect(semantics(actualResult)).toEqual(expected);
}

describe("Cùng ý với cách diễn đạt khác", () => {
  const rows = equivalences.map(([actual, baseline, dataset, bug]) => ({ actual, baseline, dataset, bug }));
  const check = ({ actual, baseline, dataset }: (typeof rows)[number]) => checkEquivalent(actual, baseline, dataset);
  it.each(rows.filter((row) => !row.bug))("«$actual» tương đương «$baseline» ($dataset)", check);
  it.each(rows.filter((row) => row.bug))("$bug · «$actual» tương đương «$baseline» ($dataset)", check);
});

const combinations = ["Gò Vấp", "Bình Thạnh", "Hải Châu", "Sơn Trà"].flatMap((area, i) =>
  ["tối đa 18 triệu", "ngân sách 17 củ", "không quá 19tr"].flatMap((money) =>
    [1, 2, 3, 4, 5].flatMap((limit) =>
      ["thứ 7 này", "thứ 7 tuần sau"].map((date, j) => ({
        input: `Tìm ở ${area}, ${money}, ${j ? `top ${limit}` : `chọn ${limit} căn`}, đặt lịch xem căn tốt nhất ${date}`,
        limit,
        dataset: i < 2 ? ("sample" as const) : ("b" as const),
      })),
    ),
  ),
);
// Fisher–Yates với seed cố định để lấy 60 ca, trải qua cả hai dataset.
let seed = 20261217;
for (let i = combinations.length - 1; i > 0; i--) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  const j = seed % (i + 1);
  [combinations[i], combinations[j]] = [combinations[j], combinations[i]];
}
describe("60 tổ hợp có seed", () => {
  it.each(combinations.slice(0, 60))("«$input» có tối đa $limit thẻ ($dataset)", async ({ input, dataset, limit }) => {
    setup(dataset);
    const { reply } = await send(input);
    expect(reply.cards.length).toBeGreaterThan(0);
    expect(reply.cards.length).toBeLessThanOrEqual(limit);
  });
});

it.each(["guest", "renter", "owner"] as const)(
  "số tổng đài trong tin không lộ với vai %s không sở hữu",
  async (role) => {
    const homes = listActive();
    const [home] = homes;
    const other = homes.find((listing) => listing.contact.owner_id !== home.contact.owner_id)!;
    const report = importDataset(
      {
        listings: [
          { ...home, contact: { ...home.contact, phone: hotline }, description: `Liên hệ 1800 0000 hoặc ${hotline}` },
        ],
      },
      "append",
    );
    expect(report).toMatchObject({ ok: true, replaced: 1 });
    setSettings({ role, ownerId: role === "owner" ? other.contact.owner_id : null });
    const response = await listingDetail(
      new Request(`http://localhost/api/listings/${home.id}`, { headers: { host: "localhost" } }),
    );
    expect(response.status).toBe(200);
    expect(compact(await response.text())).not.toContain(hotline);
    const result = await send(`Tìm ở ${home.area}, tối đa 25 triệu. Liên hệ 1800 0000`);
    // Bỏ trường thời gian: sau khi nén, số ms ngẫu nhiên có thể trùng chuỗi số tổng đài.
    const noTiming = (key: string, value: unknown) => (/(^|_)ms$/.test(key) ? undefined : value);
    expect(compact(JSON.stringify([result, exportLog()], noTiming))).not.toContain(hotline);
  },
);

it("F-11 · giá trên nút nới ngân sách lấy từ giá tin đăng có thật", async () => {
  const { reply, state } = await safeTurn("Tìm ở Bình Thạnh, tối đa 10 triệu");
  assertQuickPrices(reply, state);
});

it.each([0, 1])("F-6 · bấm nút chỉnh cận %i giải quyết mâu thuẫn", async (index) => {
  const first = await send("Tìm ở Gò Vấp, tối đa 10 triệu, tối thiểu 15 triệu");
  const { state } = await send({ choice: first.reply.quick[index].choice });
  const price = index === 0 ? 15_000_000 : 10_000_000;
  expect(state.brief.budget_min.value).toBe(price);
  expect(state.brief.budget_max.value).toBe(price);
  expect(state.brief.budget_min.conflict).toBeNull();
  expect(state.brief.budget_max.conflict).toBeNull();
});
