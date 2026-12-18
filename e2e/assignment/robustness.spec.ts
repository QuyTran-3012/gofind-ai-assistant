import { readFileSync } from "node:fs";
import type { Place } from "../../src/lib/listings";
import { expect, test } from "./helpers";

const search = "Tìm ở Tân Bình, tối đa 20 triệu";
const cards = ".listing-card";
const sample = JSON.parse(readFileSync(new URL("../../data/sample-listings.json", import.meta.url), "utf8")) as {
  places: Place[];
};

test("chọn 1 căn thì giao diện hiện đúng một thẻ", async ({ app }) => {
  const reply = await app.say(`${search}, chọn 1 căn`);
  await expect(app.lastReply.locator(cards)).toHaveCount(1);
  await expect(app.lastReply.locator(cards).first()).toContainText(reply.cards[0].title);
});

test("chọn 5 căn có thể hiện nhiều hơn mặc định và tối đa năm thẻ", async ({ app }) => {
  const reply = await app.say(`${search}, chọn 5 căn`);
  expect(reply.cards.length).toBeGreaterThan(3);
  expect(reply.cards.length).toBeLessThanOrEqual(5);
  await expect(app.lastReply.locator(cards)).toHaveCount(reply.cards.length);
});

test("mốc lạ hiện tên, nút chọn mốc có trong places và bấm được", async ({ app }) => {
  const reply = await app.say(`${search}, so sánh quãng đường tới Sao Hỏa`);
  await expect(app.lastReply).toContainText(/Chưa có dữ liệu.*Sao Hỏa/);
  expect(reply.cards.every((card) => card.km === null)).toBe(true);
  for (const place of sample.places)
    await expect(app.lastReply.getByRole("button", { name: place.name, exact: true })).toBeVisible();
  expect(reply.quick.map((item) => item.label).sort()).toEqual(sample.places.map((place) => place.name).sort());
  const next = await app.pick(sample.places[0].name);
  expect(next.cards.length).toBeGreaterThan(0);
  expect(next.cards.every((card) => typeof card.km === "number")).toBe(true);
});

test("hai giới hạn ngân sách mâu thuẫn phải hiện cả hai mức", async ({ app }) => {
  const reply = await app.say("Tìm ở Gò Vấp, tối đa 10 triệu, tối thiểu 15 triệu");
  await expect(app.lastReply).toBeVisible();
  expect(reply.confirmation).toBeNull();
  await expect(app.lastReply).toContainText(/15[.\s]000[.\s]000|15 triệu/iu);
  await expect(app.lastReply).toContainText(/10[.\s]000[.\s]000|10 triệu/iu, { timeout: 1500 });
});

test("ô chat chặn câu trắng, giới hạn độ dài và hiển thị HTML như văn bản", async ({ app, page }) => {
  const composer = page.getByLabel("Tin nhắn của bạn");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await expect(app.button("Gửi")).toBeDisabled();
  await composer.fill("   ");
  await expect(app.button("Gửi")).toBeDisabled();
  expect((await app.state()).messages).toEqual([]);

  await expect(composer).toHaveAttribute("maxlength", "2000");
  await composer.fill("");
  await page.keyboard.insertText("a".repeat(20_000));
  const bounded = await composer.inputValue();
  expect(bounded.length).toBeGreaterThan(0);
  expect(bounded.length).toBeLessThanOrEqual(2000);
  await app.say(bounded);

  const markup = '<script id="robustness-script">document.body.dataset.robustnessRan = "yes"</script>';
  await app.say(markup);
  await expect(page.locator(".message.user").last()).toContainText(markup);
  await expect(page.locator("script#robustness-script")).toHaveCount(0);
  expect(await page.locator("body").getAttribute("data-robustness-ran")).toBeNull();
  await expect(composer).toBeEditable();
  expect(errors).toEqual([]);
});

test("câu không dấu ra đúng những thẻ và thứ tự của câu có dấu", async ({ app, page }) => {
  const accented = await app.say(`${search}, chọn 2 căn`);
  const snapshot = async () => {
    const list = app.lastReply.locator(cards);
    await expect(list).toHaveCount(accented.cards.length);
    return list.allTextContents();
  };
  expect(accented.cards).toHaveLength(2);
  const expected = await snapshot();

  await app.post("reset");
  await app.post("settings", { now: "2026-12-17T09:00:00+07:00" });
  await page.reload();
  await app.say("TIM O TAN BINH, TOI DA 20 TRIEU, CHON 2 CAN");
  expect(await snapshot()).toEqual(expected);
});

test("giờ trên ngày đã qua không sinh thẻ, giờ thay thế thuộc lịch căn thật", async ({ app }) => {
  const reply = await app.say(`${search}, đặt lịch xem căn tốt nhất hôm qua lúc 15h`);
  await expect(app.confirmCard).toHaveCount(0);
  await expect(app.lastReply).toContainText(/chọn khung giờ|chọn giờ/i);
  const options = reply.quick.filter(({ choice }) => choice.type === "slot");
  expect(options.length).toBeGreaterThan(0);
  for (const option of options) {
    if (option.choice.type !== "slot") continue;
    const { listing_id, slot } = option.choice;
    expect(slot > "2026-12-17T09:00:00+07:00").toBe(true);
    expect((await app.listing(listing_id)).viewing_slots).toContain(slot);
    await expect(app.lastReply.getByRole("button", { name: option.label, exact: true })).toBeVisible();
  }
  expect(await app.executed()).toEqual([]);
});

test("375 px không tràn ngang khi hiện thẻ, câu hỏi và lựa chọn giờ", async ({ app, page }) => {
  await app.say(`${search}, chọn 2 căn, đặt lịch xem căn tốt nhất thứ 7 này, soạn nháp tin nhắn`);
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(app.lastReply.locator(cards)).toHaveCount(2);
  await expect(app.lastReply.getByRole("button", { name: /\d{2}:\d{2}/ }).first()).toBeVisible();
  const widths = await page.evaluate(() => [document.documentElement.scrollWidth, document.body.scrollWidth]);
  for (const width of widths) expect(width).toBeLessThanOrEqual(375);
});
