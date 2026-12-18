import { expect, test } from "vitest";
import { parseMoney } from "@/lib/money";

const one = (s: string) => parseMoney(s)[0];
test.each([
  ["10 củ", 10_000_000],
  ["12tr5", 12_500_000],
  ["12 triệu rưỡi", 12_500_000],
  ["12,5 triệu", 12_500_000],
  ["12.500.000đ", 12_500_000],
  ["tối đa 12 triệu", 12_000_000],
  ["dưới 10tr/tháng", 10_000_000],
  ["không quá 9 triệu", 9_000_000],
])("%s", (s, max) => expect(one(s)).toMatchObject({ max, approx: false }));
test("khoảng", () => expect(one("8-10 triệu")).toMatchObject({ min: 8_000_000, max: 10_000_000 }));
test("chỉ có mức thấp nhất", () =>
  expect(one("từ 8 triệu trở lên")).toEqual({ min: 8_000_000, approx: false, quote: "từ 8 triệu trở lên" }));
test("áng chừng", () => expect(one("tầm 12 triệu")).toMatchObject({ max: 12_000_000, approx: true }));
test("số của thứ khác", () => {
  expect(one("10 triệu 2 phòng ngủ").max).toBe(10_000_000);
  expect(parseMoney("2 phòng ngủ, 60m2, quận 1")).toEqual([]);
});
test("mơ hồ", () => {
  expect(one("ngân sách 12")).toMatchObject({ issue: "no_unit" });
  expect(one("1 tỏi 2")).toMatchObject({ max: 1_200_000_000, issue: "out_of_range" });
  expect(one("500k")).toMatchObject({ max: 500_000, issue: "out_of_range" });
});

test.each([
  ["mười lăm triệu", 15_000_000],
  ["hai mươi mốt củ", 21_000_000],
  ["một trăm linh năm triệu", 105_000_000],
  ["9500 nghìn", 9_500_000],
  ["8750 ngàn", 8_750_000],
  ["0,009 tỷ", 9_000_000],
  ["0.008 tỉ", 8_000_000],
  ["11tr25", 11_250_000],
  ["9 triệu 7 nhé", 9_700_000],
  ["9 triệu 7/tháng", 9_700_000],
  ["9 triệu 7 một tháng", 9_700_000],
  ["9 triệu 7 trở xuống", 9_700_000],
  ["9 triệu 7 đổ lại", 9_700_000],
  ["9 triệu 7 thôi", 9_700_000],
  ["9 triệu 7 nha", 9_700_000],
  ["9 triệu 7, có ban công", 9_700_000],
  ["11tr25, gần chợ", 11_250_000],
])("đọc cách viết khác: %s", (text, max) => expect(one(text)).toMatchObject({ max, approx: false }));

test.each(["phòng ngủ", "PN", "m2", "người", "tầng", "ban công"])("không gộp số đếm %s", (noun) => {
  expect(one(`11 triệu 3 ${noun}`)).toEqual({ max: 11_000_000, approx: false, quote: "11 triệu" });
  expect(parseMoney(`ngân sách 3 ${noun}`)).toEqual([]);
});

test("giữ nguyên dấu và khoảng trắng trong trích dẫn", () => {
  expect(one("Tôi muốn TỪ  7 triệu trở lên, gần chợ")).toEqual({
    min: 7_000_000,
    approx: false,
    quote: "TỪ  7 triệu trở lên",
  });
  const phrase = "khoảng  tám triệu".normalize("NFD");
  expect(one(`Tôi có ${phrase}!`)).toEqual({ max: 8_000_000, approx: true, quote: phrase });
});

test("nhiều mức giá theo thứ tự", () => {
  expect(parseMoney("giá 7 triệu; tối đa 11 triệu")).toEqual([
    { max: 7_000_000, approx: false, quote: "giá 7 triệu" },
    { max: 11_000_000, approx: false, quote: "tối đa 11 triệu" },
  ]);
});

test.each(["từ 7 triệu đến 11 triệu", "7–11 triệu", "7 triệu - 11000 nghìn"])("khoảng có đơn vị: %s", (text) => {
  expect(one(text)).toMatchObject({ min: 7_000_000, max: 11_000_000, approx: false });
});

test.each(["giá 15", "tối đa 15", "dưới 15", "tầm 15", "khoảng 15", "ngân sách 15, gần chợ"])(
  "thiếu đơn vị: %s",
  (text) => {
    expect(one(text)).toMatchObject({ issue: "no_unit" });
  },
);

test("giới hạn giá bao gồm hai đầu", () => {
  expect(one("1 triệu").issue).toBeUndefined();
  expect(one("200 triệu").issue).toBeUndefined();
  expect(one("0 triệu").issue).toBe("out_of_range");
  expect(one("201 triệu").issue).toBe("out_of_range");
});

test("không nhận đơn vị là đầu một từ khác", () => {
  expect(parseMoney("10 trong nhà; 8 tầng; 15 cửa sổ")).toEqual([]);
});

// Regression cases from review: assertions cover complete matches, not only the first amount.
test.each([
  ["tám mươi triệu", 80_000_000],
  ["tám triệu", 8_000_000],
  ["tối đa tám triệu", 8_000_000],
  ["mười tám củ", 18_000_000],
  ["toi da 12 trieu", 12_000_000],
])("phân biệt dấu trong số và từ chỉ mức: %s", (text, max) => {
  expect(parseMoney(text)).toEqual([{ max, approx: false, quote: text }]);
});

test("chấp nhận từ chỉ áng chừng không dấu", () => {
  expect(parseMoney("tam 12tr")).toEqual([{ max: 12_000_000, approx: true, quote: "tam 12tr" }]);
});

test.each(["giá tầm 12", "ngân sách tầm 12"])("thiếu đơn vị sau nhiều từ dẫn: %s", (text) => {
  expect(parseMoney(text)).toEqual([{ approx: true, quote: text, issue: "no_unit" }]);
});

test.each(["quận 2 cũ", "chung cư tầng 3 cũ", "quận 7 tôi muốn thuê", "quận 7 đông người", "1 ngăn kéo"])(
  "không coi từ khác dấu là đơn vị tiền: %s",
  (text) => expect(parseMoney(text)).toEqual([]),
);

test.each([
  "không dưới 8 triệu",
  "ko dưới 8tr",
  "tối thiểu 8 triệu",
  "hơn 8 triệu",
  "8 triệu đổ lên",
  "không ít hơn 8tr",
  "min 8tr",
])("đọc mức thấp nhất: %s", (text) => {
  expect(parseMoney(text)).toEqual([{ min: 8_000_000, approx: false, quote: text }]);
});

test.each(["không trên 10tr", "từ 10 triệu đổ lại", "từ 10 triệu trở xuống"])(
  "đọc mức cao nhất và ưu tiên hậu tố: %s",
  (text) => {
    expect(parseMoney(text)).toEqual([{ max: 10_000_000, approx: false, quote: text }]);
  },
);

test.each([
  ["8tr5-10tr", 8_500_000, 10_000_000],
  ["8 triệu rưỡi đến 10 triệu", 8_500_000, 10_000_000],
  ["10 triệu đến 12 triệu rưỡi", 10_000_000, 12_500_000],
  ["từ 8 triệu đến dưới 10 triệu", 8_000_000, 10_000_000],
  ["8tr-10", 8_000_000, 10_000_000],
  ["hai ba triệu", 2_000_000, 3_000_000],
  ["bảy tám triệu", 7_000_000, 8_000_000],
])("ghép đủ hai đầu khoảng giá: %s", (text, min, max) => {
  expect(parseMoney(text)).toEqual([{ min, max, approx: false, quote: text }]);
});

test.each([
  ["quận 1 tới 12tr", 12_000_000, "12tr"],
  ["quận 1 đến 12 triệu", 12_000_000, "12 triệu"],
  ["quận 1 - 10 triệu", 10_000_000, "10 triệu"],
])("không lấy số quận làm giá: %s", (text, max, quote) => {
  expect(parseMoney(text)).toEqual([{ max, approx: false, quote }]);
});

test.each([
  ["12 triệu năm trăm nghìn", 12_500_000],
  ["12 triệu 500k", 12_500_000],
  ["một triệu hai", 1_200_000],
  ["bảy triệu tám", 7_800_000],
  ["ngân sách 12000000", 12_000_000],
  ["giá 5.000.000", 5_000_000],
  ["mười hai triệu", 12_000_000],
])("đọc thành phần giá và số VND: %s", (text, max) => {
  expect(parseMoney(text)).toEqual([{ max, approx: false, quote: text }]);
});

test.each(["từ 8 đến 10", "ngân sách 8-10"])("khoảng giá thiếu đơn vị: %s", (text) => {
  expect(parseMoney(text)).toEqual([{ approx: false, quote: text, issue: "no_unit" }]);
});

test.each([
  ["tam muoi trieu", { max: 80_000_000, approx: false }],
  ["NGÂN SÁCH KHOẢNG MƯỜI CHÍN CỦ", { max: 19_000_000, approx: true }],
  ["từ 6tr25 tới không quá 9 triệu 750k", { min: 6_250_000, max: 9_750_000, approx: false }],
  ["một tỷ hai trăm triệu năm trăm nghìn", { max: 1_200_500_000, approx: false, issue: "out_of_range" }],
  ["không dưới 6 triệu trở xuống", { max: 6_000_000, approx: false }],
  ["từ 6500000 đến 9000000", { min: 6_500_000, max: 9_000_000, approx: false }],
  ["ngân sách tầm 6-9 triệu", { min: 6_000_000, max: 9_000_000, approx: true }],
])("kết hợp các quy tắc với số khác: %s", (text, expected) => {
  expect(parseMoney(text)).toEqual([{ ...expected, quote: text }]);
});

test.each(["NFC", "NFD"] as const)("giữ phân biệt từ có dấu dạng %s", (form) => {
  const text = "TỐI ĐA TÁM TRIỆU RƯỠI".normalize(form);
  expect(parseMoney(text)).toEqual([{ max: 8_500_000, approx: false, quote: text }]);
  expect(parseMoney("quận 3 tôi muốn thuê, 4 ngăn kéo cũ".normalize(form))).toEqual([]);
});

test("dấu phân cách không nối hai khoản độc lập", () => {
  expect(parseMoney("giá 7 triệu, ngân sách tầm 9 triệu")).toEqual([
    { max: 7_000_000, approx: false, quote: "giá 7 triệu" },
    { max: 9_000_000, approx: true, quote: "ngân sách tầm 9 triệu" },
  ]);
});

test.each([
  "giá thấp hơn 12 triệu",
  "rẻ hơn 12 triệu",
  "gia thap hon 12 trieu",
  "RE HON 12 TRIEU",
  "không vượt quá 12 triệu",
  "đừng quá 12 triệu",
  "khong vuot qua 12 trieu",
])("cụm giới hạn trên được đọc nguyên khối: %s", (text) => {
  expect(parseMoney(text)).toEqual([{ max: 12_000_000, approx: false, quote: text }]);
});

test.each([
  "ít hơn 9 triệu",
  "kém hơn 9 triệu",
  "ít hơn 12tr",
  "giá nhỏ hơn 14 triệu",
  "bé hơn 8 củ",
  "kem hon 11 trieu",
  "ÍT HƠN 15 TRIỆU",
  "kém 10 triệu",
])("họ so sánh ít hơn luôn là trần tiền: %s", (text) => {
  const amount = Number(text.match(/\d+/)![0]) * 1_000_000;
  expect(parseMoney(text)).toEqual([{ max: amount, approx: false, quote: text }]);
});
test.each(["không ít hơn 9 triệu", "không kém hơn 12tr", "khong nho hon 11 trieu"])(
  "phủ định so sánh ít hơn giữ chiều ngược: %s",
  (text) => {
    expect(parseMoney(text)).toEqual([{ min: Number(text.match(/\d+/)![0]) * 1_000_000, approx: false, quote: text }]);
  },
);

test.each([
  ["ngân sách -1 triệu", "out_of_range"],
  ["12 triệu một ngày", "period"],
  ["12 triệu/tuần", "period"],
  ["12 triệu mỗi năm", "period"],
  ["1 triệu 20", "ambiguous_fraction"],
])("giá cần làm rõ: %s", (input, issue) => {
  expect(one(input)).toMatchObject({ quote: input, issue });
});
test("số lượng căn viết bằng chữ không phải tiền", () => {
  expect(parseMoney("chọn một nghìn căn")).toEqual([]);
});
