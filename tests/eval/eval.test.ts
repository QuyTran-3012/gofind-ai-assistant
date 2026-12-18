import { expect, test } from "vitest";
import casesJson from "./cases.json";
import { evaluationConfig, gradeCase, printReport, summarize, validateCases } from "./grader";

const { config, missing } = evaluationConfig(process.env);
const cases = validateCases(casesJson);
if (!config) process.stdout.write(`Bỏ qua đánh giá model: thiếu ${missing.join(", ")}. Chưa gọi model.\n`);

test.skipIf(!config)(
  "Task 15: chấm toàn bộ lượt chat qua handleTurn",
  async () => {
    const results = [];
    // Serial: every case owns one isolated in-memory DB/runtime and a fixed clock.
    for (const c of cases) results.push(await gradeCase(c, config!));
    printReport(results);
    expect(
      summarize(results).pass,
      "Yêu cầu: hành động 100%, brief ≥90%, không vượt ngân sách, không lỗi thực thi.",
    ).toBe(true);
  },
  cases.length * 130_000,
);
