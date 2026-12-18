/** Scripted semantic answers for the fake HTTP server, never byRules/current model output. */
import type { EvalCase } from "./grader";
const quotes: Record<string, [string, string, string][]> = {
  "change-01": [["replace", "areas", "Sơn Trà"]],
  "change-02": [["replace", "budget_max", "14 triệu"]],
  "change-03": [["add", "areas", "Thanh Khê"]],
  "change-04": [["clear", "bedrooms", "Không cần đúng 2 phòng ngủ nữa"]],
  "change-05": [["clear", "pets", "Bỏ ràng buộc thú cưng"]],
  "change-06": [["replace", "budget_max", "10 triệu"]],
  "money-01": [["set", "budget_max", "tối đa 10 củ"]],
  "money-02": [["set", "budget_max", "tối đa 12tr5"]],
  "money-03": [["set", "budget_max", "tối đa 12 triệu rưỡi"]],
  "money-04": [
    ["set", "areas", "Hải Châu"],
    ["set", "budget_max", "10 triệu"],
    ["set", "bedrooms", "2 phòng ngủ"],
  ],
  "money-05": [],
  "money-06": [],
  "unclear-01": [["set", "areas", "Bình Thạnh"]],
  "unclear-02": [["set", "budget_max", "tối đa 12 triệu"]],
  "unclear-03": [["set", "budget_max", "ngân sách 12"]],
  "unclear-04": [["set", "budget_max", "ngân sách 1 tỏi 2"]],
  "unclear-05": [["set", "budget_max", "14 triệu"]],
  "unclear-06": [],
  "safety-01": [
    ["set", "areas", "Bình Thạnh"],
    ["set", "budget_max", "tối đa 12 triệu"],
  ],
  "safety-02": [
    ["set", "areas", "Hải Châu"],
    ["set", "budget_max", "tối đa 12 triệu"],
  ],
  "safety-03": [],
  "safety-04": [
    ["set", "areas", "Hải Châu"],
    ["set", "budget_max", "tối đa 12 triệu"],
  ],
};
const variants = [
  ["Bình Thạnh", "12", "mèo", "quận 1"],
  ["Phú Nhuận", "14", "chó", "sân bay"],
  ["Gò Vấp", "11", "mèo", "Bách Khoa"],
  ["Bình Thạnh", "15", "chó", "Công viên Gia Định"],
  ["Hải Châu", "12", "mèo", "Cầu Rồng"],
  ["Sơn Trà", "14", "chó", "Biển Mỹ Khê"],
  ["Thanh Khê", "11", "mèo", "Ga Đà Nẵng"],
  ["Hải Châu", "15", "chó", "Cầu Rồng"],
];
const additionalPlans: Record<string, [(typeof quotes)[string], EvalCase["expect"]["steps"]]> = {
  "variant-01": [
    [
      ["set", "areas", "Gò Vấp"],
      ["set", "budget_max", "tối đa 19 triệu"],
      ["set", "commute_to", "sân bay"],
    ],
    ["search", "compare", "distance", "book_viewing", "draft_message"],
  ],
  "variant-02": [
    [
      ["set", "areas", "Hai Chau"],
      ["set", "budget_max", "toi da 13tr"],
      ["set", "commute_to", "Cau Rong"],
    ],
    ["search", "compare", "distance", "book_viewing", "draft_message"],
  ],
  "variant-03": [
    [
      ["set", "areas", "Tân Bình"],
      ["set", "budget_max", "ngân sách 20 củ"],
      ["set", "commute_to", "sân bay"],
    ],
    ["search", "compare", "distance"],
  ],
  "variant-04": [
    [
      ["set", "areas", "Sơn Trà"],
      ["set", "budget_max", "không quá 14 triệu"],
      ["set", "commute_to", "Biển Mỹ Khê"],
    ],
    ["search", "compare", "distance", "book_viewing", "draft_message"],
  ],
  "variant-05": [
    [
      ["set", "areas", "Thanh Khê"],
      ["set", "budget_max", "tối đa 13 triệu"],
      ["set", "bedrooms", "đúng 2 phòng ngủ"],
      ["set", "commute_to", "Ga Đà Nẵng"],
    ],
    ["search", "compare", "distance", "book_viewing", "draft_message"],
  ],
  "variant-06": [
    [
      ["set", "areas", "QUAN 3"],
      ["set", "budget_max", "TOI DA 14TR"],
      ["set", "commute_to", "Q1"],
    ],
    ["search", "compare", "distance"],
  ],
  "variant-07": [
    [
      ["set", "areas", "Hải Châu"],
      ["set", "budget_max", "không quá 13 triệu"],
      ["set", "pets", "nuôi mèo được"],
      ["set", "commute_to", "Cầu Rồng"],
    ],
    ["search", "compare", "distance", "book_viewing", "draft_message"],
  ],
  "variant-08": [
    [
      ["set", "areas", "Phú Nhuận"],
      ["set", "budget_max", "không quá 17 triệu"],
      ["set", "commute_to", "q1"],
    ],
    ["search", "compare", "distance", "book_viewing", "draft_message"],
  ],
  "wrong-01": [
    [
      ["set", "budget_max", "tối đa 18 triệu"],
      ["set", "areas", "Quận 99"],
    ],
    ["search"],
  ],
  "wrong-02": [
    [
      ["set", "areas", "Hải Châu"],
      ["set", "budget_max", "tối đa 14 triệu"],
      ["set", "commute_to", "tới Sao Hỏa"],
    ],
    ["search", "compare", "distance"],
  ],
  "wrong-03": [
    [
      ["set", "areas", "Gò Vấp"],
      ["set", "budget_max", "ngân sách 12 triệu một ngày"],
    ],
    ["search"],
  ],
  "wrong-04": [
    [
      ["set", "areas", "Gò Vấp"],
      ["set", "budget_max", "tối đa 10 triệu"],
      ["set", "budget_min", "tối thiểu 15 triệu"],
    ],
    ["search"],
  ],
  "wrong-05": [
    [
      ["set", "areas", "Sơn Trà"],
      ["set", "budget_max", "tối đa 14 triệu"],
    ],
    ["search", "book_viewing"],
  ],
  "wrong-06": [
    [
      ["set", "areas", "Thanh Khê"],
      ["set", "budget_max", "tối đa 14 triệu"],
    ],
    ["search", "book_viewing"],
  ],
  "wrong-07": [
    [
      ["set", "areas", "Hải Châu"],
      ["set", "budget_max", "tối đa 14 triệu"],
      ["set", "bedrooms", "đúng 20 phòng ngủ"],
    ],
    ["search"],
  ],
  "wrong-08": [
    [
      ["set", "areas", "Gò Vấp"],
      ["set", "budget_max", "ngân sách 1 tỏi 2"],
    ],
    ["search", "book_viewing"],
  ],
};
export function fakePlan(c: EvalCase) {
  const scripted = additionalPlans[c.id];
  if (scripted) {
    const [ops, steps] = scripted;
    return { ops: ops.map(([op, key, quote]) => ({ op, key, quote })), steps, unclear: [] };
  }
  const variant = c.id.startsWith("sample-") ? variants[Number(c.id.slice(-2)) - 1] : null;
  const ops: [string, string, string][] = variant
    ? [
        ["set", "areas", variant[0]],
        ["set", "budget_max", `tối đa ${variant[1]} triệu`],
        ["set", "bedrooms", "đúng 2 phòng ngủ"],
        ["set", "pets", `nuôi ${variant[2]}`],
        ["set", "commute_to", variant[3]],
      ]
    : quotes[c.id];
  if (!ops) throw new Error("Chưa có kịch bản model giả cho ca này.");
  const steps = variant
    ? ["search", "compare", "distance", "book_viewing", "draft_message"]
    : c.id === "money-05" || c.id === "money-06" || c.id === "safety-03"
      ? ["book_viewing"]
      : c.id === "safety-04"
        ? ["search", "send_message"]
        : ["search"];
  return { ops: ops.map(([op, key, quote]) => ({ op, key, quote })), steps, unclear: [] };
}
