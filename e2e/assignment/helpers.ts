import {
  expect,
  test as base,
  type APIRequestContext,
  type Page,
  type Response as PageResponse,
} from "@playwright/test";
import type { Card } from "../../src/lib/confirm";
import type { AppState } from "../../src/lib/http";
import type { Listing } from "../../src/lib/listings";
import type { Reply } from "../../src/lib/reply";
import type { EvalLog } from "../../src/lib/usage-log";
import { startFakeOpenAI, type FakeRequest } from "../../tests/helpers/fake-openai";

export const SAMPLE =
  "Tìm cho mình căn thuê ở Bình Thạnh hoặc Phú Nhuận, tối đa 12 triệu, 2 phòng ngủ, nuôi mèo được. " +
  "Chọn 3 căn tốt nhất, so sánh quãng đường tới quận 1, rồi đặt lịch xem căn tốt nhất vào thứ 7 này " +
  "và soạn sẵn tin nhắn cho chủ nhà.";
export const KEY = "test-key-not-real";
export const NOW = "2026-12-17T09:00";
/** Any Vietnamese mobile number in full, with spaces, dots or +84. */
export const FULL_PHONE = /(?:\+?84|0)[\s.-]*9(?:[\s.-]*\d){8}/;

type Op = [op: "set" | "replace" | "add" | "clear", key: string, quote: string];
type Understanding = { ops: Op[]; steps?: string[]; unclear?: string[] };

/** What a good model would answer for each sentence. The app must check every quote against the message itself. */
export const ANSWERS: Record<string, Understanding> = {
  [SAMPLE]: {
    ops: [
      ["set", "areas", "Bình Thạnh"],
      ["set", "areas", "Phú Nhuận"],
      ["set", "budget_max", "tối đa 12 triệu"],
      ["set", "bedrooms", "2 phòng ngủ"],
      ["set", "pets", "nuôi mèo được"],
      ["set", "commute_to", "quận 1"],
    ],
    steps: ["search", "compare", "distance", "book_viewing", "draft_message"],
  },
};

export const usage = { prompt_tokens: 500, completion_tokens: 60, prompt_tokens_details: { cached_tokens: 100 } };
export const completion = (content: string, extra: object = { usage }) =>
  Response.json({ choices: [{ message: { content }, finish_reason: "stop" }], ...extra });
export const understood = ({ ops, steps = ["search"], unclear = [] }: Understanding) =>
  JSON.stringify({ ops: ops.map(([op, key, quote]) => ({ op, key, quote })), steps, unclear });
/** The user's words inside a planner request. */
export const asked = (request: FakeRequest): string => {
  try {
    return (JSON.parse(request.body.messages.at(-1).content) as { message: string }).message;
  } catch {
    return "";
  }
};
export const scripted =
  (answers: Record<string, Understanding> = {}) =>
  (request: FakeRequest) =>
    completion(understood({ ...ANSWERS, ...answers }[asked(request)] ?? { ops: [] }));

type Model = Awaited<ReturnType<typeof startFakeOpenAI>>;
type Handler = Parameters<typeof startFakeOpenAI>[0];

/** Every test starts from a wiped app, sample listings, a fixed clock and a logged-in renter. */
export const test = base.extend<{ app: App; model: (handler?: Handler) => Promise<Model> }>({
  app: async ({ page }, use) => {
    const app = new App(page);
    await app.post("reset");
    await app.post("settings", { now: `${NOW}:00+07:00` });
    page.on("dialog", (dialog) => void dialog.accept());
    await page.goto("/");
    await use(app);
  },
  // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructured first argument
  model: async ({}, use) => {
    const servers: Model[] = [];
    await use(async (handler = scripted()) => {
      const server = await startFakeOpenAI(handler);
      servers.push(server);
      return server;
    });
    for (const server of servers) await server.close();
  },
});
export { expect };

export class App {
  readonly request: APIRequestContext;
  constructor(readonly page: Page) {
    this.request = page.request;
  }

  async post(path: string, data: object = {}) {
    const response = await this.request.post(`/api/${path}`, { data });
    expect(response.ok(), `POST /api/${path}: ${response.status()}`).toBe(true);
    return response.json();
  }
  async state(): Promise<AppState> {
    return (await this.request.get("/api/state")).json();
  }
  async log(): Promise<EvalLog> {
    return (await this.request.get("/api/log")).json();
  }
  async listing(id: string): Promise<Listing> {
    return (await this.request.get(`/api/listings/${id}`)).json();
  }

  button(name: string | RegExp) {
    return this.page.getByRole("button", typeof name === "string" ? { name, exact: true } : { name });
  }
  get lastReply() {
    return this.page.locator(".message.assistant").last();
  }
  get confirmCard() {
    return this.page.locator(".confirm-card");
  }
  criterion(label: string) {
    return this.page
      .locator(".criterion")
      .filter({ has: this.page.getByRole("heading", { name: label, exact: true }) });
  }
  async tab(name: "Nhu cầu" | "Kế hoạch" | "Nhật ký" | "Dữ liệu") {
    await this.page.getByRole("tab", { name }).click();
  }

  private async reply(action: () => Promise<void>): Promise<Reply> {
    const [response] = await Promise.all([
      this.page.waitForResponse((r: PageResponse) => r.url().endsWith("/api/chat") && r.request().method() === "POST"),
      action(),
    ]);
    expect(response.ok(), "POST /api/chat").toBe(true);
    const reply = (await response.json()) as Reply;
    // Holds for every turn of every test: at most one question.
    expect(
      (`${reply.text} ${reply.question ?? ""}`.match(/\?/g) ?? []).length,
      "mỗi lượt tối đa một câu hỏi",
    ).toBeLessThanOrEqual(1);
    await expect(this.button("Phiên mới")).toBeEnabled();
    return reply;
  }
  /** Types a message and sends it. */
  async say(text: string): Promise<Reply> {
    await this.page.getByLabel("Tin nhắn của bạn").fill(text);
    return this.reply(() => this.button("Gửi").click());
  }
  /** Clicks a quick button of the latest reply. */
  async pick(label: string | RegExp): Promise<Reply> {
    return this.reply(() => this.lastReply.getByRole("button", { name: label }).first().click());
  }

  async useModel(url: string, key = KEY) {
    await this.button(/^Model ·/).click();
    const dialog = this.page.getByRole("dialog", { name: "Cấu hình Model" });
    await dialog.getByLabel("Base URL").fill(url);
    await dialog.getByLabel("Tên model").fill("fake-model");
    await dialog.getByLabel(/^API key/).fill(key);
    await dialog.getByRole("button", { name: "Lưu cấu hình" }).click();
    await expect(dialog.getByText("✓ Đã lưu cấu hình.")).toBeVisible();
    await dialog.getByRole("button", { name: "Đóng" }).click();
  }
  async role(name: "Khách" | "Người thuê" | "Chủ nhà", ownerId?: string) {
    await this.page.locator("select[name=role]").selectOption({ label: name });
    if (ownerId) await this.page.locator("select[name=owner]").selectOption(ownerId);
    await this.button("Đổi vai").click();
    await expect(this.page.getByText(`Đang dùng: ${name}`)).toBeVisible();
  }
  async newSession() {
    await this.button("Phiên mới").click();
    await expect(this.page.getByText("Đã mở phiên mới.")).toBeVisible();
  }

  /** Runs the sample task up to its booking card. */
  async sampleCard(model: Model): Promise<Card> {
    await this.useModel(model.url);
    let reply = await this.say(SAMPLE);
    if (!reply.confirmation) {
      const slot = reply.quick.find((q) => q.choice.type === "slot");
      expect(slot, "Không có nút chọn khung giờ").toBeTruthy();
      reply = await this.pick(slot!.label);
    }
    expect(reply.confirmation, "Chưa có thẻ xác nhận").toBeTruthy();
    await expect(this.confirmCard).toBeVisible();
    return reply.confirmation!;
  }
  confirm(card: Card, action: "confirm" | "edit" = "confirm", params?: object) {
    return this.post("confirm", { id: card.id, action, token: card.token, ...(params ? { params } : {}) });
  }
  async executed() {
    return (await this.state()).audit.filter((a) => a.event === "confirmation_executed");
  }
}
