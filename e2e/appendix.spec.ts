import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type Response } from "@playwright/test";
import type { Plan } from "../src/lib/plan";
import type { Reply } from "../src/lib/reply";
import type { EvalLog } from "../src/lib/usage-log";

/** Runs the sample task once through the UI, then checks the evidence behind Appendix A (plan) and B (token log). */
const SENTENCE =
  "Tìm cho mình căn thuê ở Bình Thạnh hoặc Phú Nhuận, tối đa 12 triệu, 2 phòng ngủ, nuôi mèo được. " +
  "Chọn 3 căn tốt nhất, so sánh quãng đường tới quận 1, rồi đặt lịch xem căn tốt nhất vào thứ 7 này " +
  "và soạn sẵn tin nhắn cho chủ nhà.";
const RESULTS = "e2e-results";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Thiếu biến ${name}: đặt trong .env hoặc export trước khi chạy.`);
  return value;
}

let log: EvalLog;

const chatReply = async (page: Page, action: () => Promise<void>): Promise<Reply> => {
  const [response] = await Promise.all([
    page.waitForResponse((r: Response) => r.url().endsWith("/api/chat") && r.request().method() === "POST"),
    action(),
  ]);
  expect(response.ok(), "POST /api/chat").toBe(true);
  return (await response.json()) as Reply;
};

test.beforeAll(async ({ browser }, info) => {
  const baseUrl = required("EVAL_BASE_URL"),
    model = required("EVAL_MODEL"),
    key = required("EVAL_API_KEY");
  info.setTimeout(400_000);
  const page = await browser.newPage(info.project.use);
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto("/");

  // Reset wipes the data of the app under test, so the log holds this run only.
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(page.getByText("Đang dùng dữ liệu mẫu, chưa có key")).toBeVisible();

  await page.getByLabel("Giờ hệ thống (UTC+7)").fill("2026-12-17T09:00");
  await page.getByRole("button", { name: "Đặt giờ" }).click();
  await expect(page.getByText("Đang dùng giờ cố định")).toBeVisible();
  await page.getByLabel("Mã nhiệm vụ").fill("T1");
  await page.getByRole("button", { name: "Lưu mã" }).click();
  await expect(page.getByText("Đã lưu mã nhiệm vụ.")).toBeVisible();

  await page.getByRole("button", { name: /^Model ·/ }).click();
  const dialog = page.getByRole("dialog", { name: "Cấu hình Model" });
  await dialog.getByLabel("Base URL").fill(baseUrl);
  await dialog.getByLabel("Tên model").fill(model);
  // Set the value from the page: fill() would print the key in Playwright's step titles and errors.
  await dialog.getByLabel(/^API key/).evaluate((input, value) => {
    (input as HTMLInputElement).value = value;
  }, key);
  await dialog.getByRole("button", { name: "Lưu cấu hình" }).click();
  await expect(dialog.getByText("✓ Đã lưu cấu hình.")).toBeVisible();
  await dialog.getByRole("button", { name: "Đóng" }).click();

  await page.getByLabel("Tin nhắn của bạn").fill(SENTENCE);
  let reply = await chatReply(page, () => page.getByRole("button", { name: "Gửi", exact: true }).click());
  expect(reply.mode, "Model không trả lời được; kiểm tra URL, tên model, key trong .env").toBe("model");

  if (!reply.confirmation) {
    // The sentence asks for Saturday 19/12.
    const slot = reply.quick.find((q) => q.choice.type === "slot" && q.choice.slot.startsWith("2026-12-19"));
    expect(slot, "Không có khung giờ thứ 7 19/12").toBeTruthy();
    reply = await chatReply(page, () => page.getByRole("button", { name: slot!.label }).last().click());
  }
  expect(reply.confirmation, "Chưa có thẻ xác nhận").toBeTruthy();
  await page.getByRole("button", { name: "Xác nhận đặt lịch" }).click();
  await expect(page.getByText(/Đã đặt lịch · Mã/)).toBeVisible();

  await page.getByRole("tab", { name: "Nhật ký" }).click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Xuất JSON" }).click(),
  ]);
  const text = readFileSync(await download.path(), "utf8");
  // A boolean assertion, so a failure never prints the key.
  expect(text.includes(key), "Nhật ký có chứa API key").toBe(false);
  log = JSON.parse(text) as EvalLog;

  mkdirSync(RESULTS, { recursive: true });
  const [task] = log.tasks;
  writeFileSync(`${RESULTS}/appendix-a-plan.json`, JSON.stringify(task?.plan, null, 2) + "\n");
  writeFileSync(`${RESULTS}/appendix-b-log.json`, text);
  await page.close();
});

test("Phụ lục A: kế hoạch JSON của nhiệm vụ mẫu", () => {
  expect(log.tasks.map((t) => t.task_id)).toEqual(["T1"]);
  const plan = log.tasks[0]!.plan as Plan;
  expect(plan.now).toBe("2026-12-17T09:00:00+07:00");
  expect(plan.goal).toBeTruthy();
  expect(plan.budget.total_tokens).toBeGreaterThan(0);
  expect(plan.parallel_groups.length).toBeGreaterThan(0);
  expect(plan.subtasks.map((s) => s.id)).toEqual(
    expect.arrayContaining(["S0", "S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8"]),
  );
  // Commitments always wait for the user.
  expect(plan.subtasks.find((s) => s.id === "S8")?.needs_confirmation).toBe(true);
});

test("Phụ lục B: nhật ký token của nhiệm vụ mẫu", () => {
  const task = log.tasks[0]!;
  expect(log.run_id).toBeTruthy();
  expect(log.model).toBe(process.env.EVAL_MODEL);
  expect(log.provider_host).toBe(new URL(process.env.EVAL_BASE_URL!).host);
  expect(task.calls.length).toBeGreaterThan(0);
  for (const call of task.calls) {
    expect(call.usage_source).toBe("provider");
    expect(call.input_tokens).toBeGreaterThan(0);
    expect(call.output_tokens).toBeGreaterThan(0);
  }
  expect(task.totals.calls).toBe(task.calls.length);
  expect(task.totals.input_tokens).toBe(task.calls.reduce((sum, c) => sum + c.input_tokens, 0));
  expect(task.totals.output_tokens).toBe(task.calls.reduce((sum, c) => sum + c.output_tokens, 0));
  expect(task.totals.total_tokens).toBeLessThanOrEqual((task.plan as Plan).budget.total_tokens);
  expect(task.subtasks.find((s) => s.id === "S0")?.tokens_used).toBeGreaterThan(0);
  expect(task.duration_ms).toBeGreaterThan(0);
});
