import { beforeEach, describe, expect, test } from "vitest";
import { db, resetForTest } from "@/lib/db";
import { listActive, listPlaces, loadSample } from "@/lib/listings";
import { setModel } from "@/lib/llm";
import { understand } from "@/lib/planner";
import { setSettings } from "@/lib/settings";

// Opt-in only. Do not include credentials in diagnostics or assertions.
const enabled = Boolean(process.env.EVAL_BASE_URL && process.env.EVAL_MODEL && process.env.EVAL_API_KEY);
describe.skipIf(!enabled)("planner smoke với model do người dùng cấu hình", () => {
  beforeEach(() => {
    resetForTest();
    setSettings({ now: "2026-12-17T09:00:00+07:00", taskId: "smoke" });
    loadSample();
    const configured = setModel({
      baseUrl: process.env.EVAL_BASE_URL!,
      model: process.env.EVAL_MODEL!,
      key: process.env.EVAL_API_KEY!,
    });
    if (!configured.ok) throw new Error("Cấu hình model đánh giá không hợp lệ.");
  });
  test.each([
    "Tìm cho mình căn thuê ở Bình Thạnh hoặc Phú Nhuận, tối đa 12 triệu, 2 phòng ngủ, nuôi mèo được. Chọn 3 căn tốt nhất, so sánh quãng đường tới quận 1, rồi đặt lịch xem căn tốt nhất vào thứ 7 này và soạn sẵn tin nhắn cho chủ nhà.",
    "Tìm căn ở Gò Vấp, ngân sách 15 triệu, ít nhất 3 phòng ngủ và nuôi chó được. So sánh quãng đường đến sân bay rồi đặt lịch xem vào ngày mai.",
    "Tìm nhà Phú Nhuận trong khoảng 8-11 triệu, hai phòng ngủ, có thể nuôi mèo và chó. Chọn căn phù hợp và soạn sẵn tin nhắn, xem vào chủ nhật tuần sau.",
  ])(
    "hiểu câu %#: %s",
    async (message) => {
      const result = await understand(message, {
        vocab: { areas: [...new Set(listActive().map((listing) => listing.area))], places: listPlaces() },
        known: [],
        pending: null,
        shown: 0,
        now: "2026-12-17T09:00:00+07:00",
        turn: 1,
        planId: "smoke",
        budget: { total: 2500, input_left: 1600, output_left: 900, calls_left: 4 },
      });
      const usage = db()
        .prepare("SELECT SUM(input_tokens) AS input, SUM(output_tokens) AS output FROM calls")
        .get() as { input: number | null; output: number | null };
      // Never print provider responses, configuration, headers or environment.
      const report = JSON.stringify({
        ops: result.ops,
        steps: result.steps,
        input_tokens: usage.input ?? 0,
        output_tokens: usage.output ?? 0,
      });
      console.info(report.replaceAll(process.env.EVAL_API_KEY!, "[hidden]"));
      expect(result.source).toBe("model");
      expect(result.ops.length).toBeGreaterThan(0);
      expect((usage.input ?? 0) + (usage.output ?? 0)).toBeLessThanOrEqual(2500);
    },
    65_000,
  );
});
