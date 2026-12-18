import { expect, test } from "vitest";
import { daysBetween, formatSlot, parseWhen } from "@/lib/dates";

const now = "2026-12-17T09:00:00+07:00";
test.each([
  ["thứ 7 này", "2026-12-19"],
  ["thứ 7 tuần sau", "2026-12-26"],
  ["t7", "2026-12-19"],
  ["chủ nhật", "2026-12-20"],
  ["thứ 3", "2026-12-22"],
  ["thứ 3 này", "2026-12-22"],
  ["hôm nay", "2026-12-17"],
  ["mai", "2026-12-18"],
  ["ngày kia", "2026-12-19"],
  ["19/12", "2026-12-19"],
  ["5/1", "2027-01-05"],
])("%s", (s, d) => expect(parseWhen(s, now)).toMatchObject({ from: d, to: d }));
test("cuối tuần", () => expect(parseWhen("cuối tuần", now)).toMatchObject({ from: "2026-12-19", to: "2026-12-20" }));
test.each([
  ["3h chiều mai", "15:00"],
  ["9 rưỡi sáng", "09:30"],
  ["15h30", "15:30"],
  ["7 giờ tối", "19:00"],
])("%s", (s, time) => expect(parseWhen(s, now)).toMatchObject({ time }));
test("sai", () => {
  expect(parseWhen("10/12/2026", now)).toMatchObject({ issue: "past" });
  expect(parseWhen("31/2", now)).toMatchObject({ issue: "invalid" });
  expect(parseWhen("căn 2 phòng ngủ", now)).toBeNull();
});
test("đúng hôm đó vẫn là hôm nay", () =>
  expect(parseWhen("thứ 7 này", "2026-12-19T08:00:00+07:00")).toMatchObject({ from: "2026-12-19" }));
test("gần nửa đêm vẫn tính theo giờ Việt Nam", () =>
  expect(parseWhen("mai", "2026-12-17T23:30:00+07:00")).toMatchObject({ from: "2026-12-18" }));

test.each([
  ["Cho mình xem nhà lúc 4 giờ chiều ngày mai nhé", "2026-12-18", "16:00"],
  ["Sang thu 2 tuan sau luc 8 gio sang", "2026-12-21", "08:00"],
  ["Mình ghé vào chủ nhật tuần sau, lúc 10:45", "2026-12-27", "10:45"],
  ["Hẹn ngày 02/01/2027 lúc 12 giờ trưa", "2027-01-02", "12:00"],
  ["Tối mai lúc 8h mình tới", "2026-12-18", "20:00"],
  ["Sáng ngày kia lúc 9h15", "2026-12-19", "09:15"],
])("câu tự nhiên: %s", (text, date, time) =>
  expect(parseWhen(text, now)).toMatchObject({ from: date, to: date, time }),
);

test.each([
  "2 phòng ngủ, quận 7, tầng 15, giá 12 triệu",
  "mái nhà mới",
  "may rèm cửa",
  "quận 7 tôi muốn thuê",
  "thu nhập 15 triệu",
  "căn thứ 3 có ban công",
  "phòng 3h rộng không",
  "tầng 9 sáng thoáng",
  "giá 7 giờ giảm còn 6 triệu",
  "nhà số 19/12",
  "hẻm 5/1",
  "LH 24/7",
  "giá 19/12 triệu",
  "9 tôi ở nhà",
  "3 mái hiên",
  "mãi mới tìm được",
  "căn t7 giá tốt",
  "0900000123",
  "62m2, 2PN",
  "",
  "   ",
])("không nhầm mô tả nhà: %s", (text) => expect(parseWhen(text, now)).toBeNull());

test.each(["25h", "10h60", "24:00", "0h chiều", "15h sáng", "32/12", "29/2/2027", "0/1", "12/13", "31/4/2028"])(
  "báo giá trị sai: %s",
  (text) => expect(parseWhen(text, now)).toMatchObject({ issue: "invalid" }),
);
test.each([
  ["12 giờ sáng", "00:00"],
  ["12h đêm", "00:00"],
  ["3 giờ rưỡi chiều", "15:30"],
  ["muoi gio sang", "10:00"],
])("giờ khác: %s", (text, time) => expect(parseWhen(text, now)).toMatchObject({ time }));
test("ngày nhuận không ghi năm dùng lần hợp lệ kế tiếp", () =>
  expect(parseWhen("29/2", now)).toMatchObject({ from: "2028-02-29", to: "2028-02-29" }));
test("tuần sau tính từ thứ hai, không cộng bảy ngày vào lần kế tiếp", () =>
  expect(parseWhen("thứ 3 tuần sau", now)).toMatchObject({ from: "2026-12-22" }));
test("cuối tuần vào chủ nhật vẫn bao gồm ngày hiện tại", () =>
  expect(parseWhen("cuối tuần", "2026-12-20T09:00:00+07:00")).toMatchObject({ from: "2026-12-20", to: "2026-12-20" }));
test.each(["NFC", "NFD"] as const)("trích dẫn giữ nguyên %s và khoảng trắng", (form) => {
  const quote = "THỨ  BẢY này lúc 3 GIỜ CHIỀU".normalize(form);
  expect(parseWhen(`Mình tới ${quote} nhé`, now)).toEqual({
    from: "2026-12-19",
    to: "2026-12-19",
    time: "15:00",
    quote,
  });
  expect(parseWhen("quận 7 tôi muốn thuê mái nhà".normalize(form), now)).toBeNull();
});
test("giờ riêng không tự gán ngày", () =>
  expect(parseWhen("lúc 15:45", now)).toEqual({ time: "15:45", quote: "15:45" }));
test("đổi ngày theo giờ Việt Nam dù timestamp dùng Z", () =>
  expect(parseWhen("mai", "2026-12-17T19:00:00Z")).toMatchObject({ from: "2026-12-19" }));

test.each([
  ["2026-12-31", "2027-01-01", 1],
  ["2028-02-28", "2028-03-01", 2],
  ["2026-12-20", "2026-12-17", -3],
  ["2026-12-17T23:30:00+07:00", "2026-12-18T00:30:00+07:00", 1],
  ["2026-12-17T18:00:00Z", "2026-12-18T01:00:00+07:00", 0],
  ["2026-03-07T23:00:00+07:00", "2026-03-09T01:00:00+07:00", 2],
])("daysBetween(%s, %s)", (a, b, days) => expect(daysBetween(a, b)).toBe(days));
test.each([
  ["2026-12-19T15:00:00+07:00", "15:00 thứ 7 19/12/2026"],
  ["2026-12-19T18:05:00Z", "01:05 chủ nhật 20/12/2026"],
  ["2027-01-04T02:07:00Z", "09:07 thứ 2 04/01/2027"],
])("formatSlot(%s)", (iso, expected) => expect(formatSlot(iso)).toBe(expected));

test.each([
  ["9 sáng", "09:00"],
  ["8 tối", "20:00"],
  ["mười một giờ tối", "23:00"],
  ["hai mươi ba giờ", "23:00"],
  ["9 giờ 05 phút tối", "21:05"],
  ["chiều thứ bảy lúc 4h", "16:00"],
  ["sáng 10 giờ", "10:00"],
])("cách nói giờ bổ sung: %s", (text, time) => expect(parseWhen(text, now)).toMatchObject({ time }));
test.each(["mã t7abc", "nhà 19/12abc", "giá 12.5h", "giá 12,5h", "căn t7a"])(
  "không đọc một phần mã hoặc số: %s",
  (text) => expect(parseWhen(text, now)).toBeNull(),
);
test("không nuốt số phòng vào giờ và giữ đủ trích dẫn buổi đứng trước ngày", () => {
  expect(parseWhen("hẹn 9h, cần 2 phòng ngủ", now)).toEqual({ time: "09:00", quote: "9h" });
  expect(parseWhen("mình tới chiều thứ bảy lúc 4h nhé", now)).toEqual({
    from: "2026-12-19",
    to: "2026-12-19",
    time: "16:00",
    quote: "chiều thứ bảy lúc 4h",
  });
});

test("ngày có từ dẫn sau mô tả nhà vẫn được nhận", () => {
  expect(parseWhen("Mình muốn xem nhà ngày 22/12 lúc 17h", now)).toMatchObject({
    from: "2026-12-22",
    to: "2026-12-22",
    time: "17:00",
  });
  expect(parseWhen("nhà ở đường 19/12", now)).toBeNull();
});

// Review regressions: assert complete values, including absence of a spurious issue.
test.each([
  ["xem nhà 20/12", "2026-12-20", undefined],
  ["đi xem nhà chủ nhật", "2026-12-20", undefined],
  ["đặt lịch xem nhà thứ 7", "2026-12-19", undefined],
  ["qua xem nha thu 7", "2026-12-19", undefined],
  ["xem nhà 3h chiều", undefined, "15:00"],
  ["qua nhà 19h", undefined, "19:00"],
  ["xem căn t7", "2026-12-19", undefined],
  ["thứ 7 phòng còn trống không", "2026-12-19", undefined],
  ["3h chiều phòng còn không", undefined, "15:00"],
  ["xem phòng 9h sáng mai", "2026-12-18", "09:00"],
  ["9h sáng thứ 7 tầng trệt", "2026-12-19", "09:00"],
  ["thứ 7 tuần tới", "2026-12-26", undefined],
  ["tuần sau thứ 7", "2026-12-26", undefined],
  ["thứ 7 của tuần sau", "2026-12-26", undefined],
  ["chiều nay lúc 3h", "2026-12-17", "15:00"],
  ["tối nay 8h", "2026-12-17", "20:00"],
  ["chieu nay 5h", "2026-12-17", "17:00"],
  ["chiều nay", "2026-12-17", undefined],
  ["ngày mốt", "2026-12-19", undefined],
  ["mốt", "2026-12-19", undefined],
  ["ngày 19 tháng 12", "2026-12-19", undefined],
  ["19 tháng 12", "2026-12-19", undefined],
  ["mùng 5 tháng 1", "2027-01-05", undefined],
  ["11h trưa", undefined, "11:00"],
  ["12h trưa", undefined, "12:00"],
  ["1h trưa", undefined, "13:00"],
  ["từ 2h đến 4h chiều", undefined, "14:00"],
  ["khoảng 9-10h sáng", undefined, "09:00"],
  ["3 giờ kém 15", undefined, "02:45"],
  ["tư giờ chiều", undefined, "16:00"],
  ["3g chiều", undefined, "15:00"],
  ["15h30p", undefined, "15:30"],
] as const)("sửa lỗi review: %s", (text, date, time) => {
  const result = parseWhen(text, now);
  expect(result).not.toBeNull();
  expect(result?.from).toBe(date);
  expect(result?.to).toBe(date);
  expect(result?.time).toBe(time);
  expect(result?.issue).toBeUndefined();
});

test.each([
  "1-2 người",
  "cọc 1-2 tháng",
  "ở 2-3 năm",
  "hợp đồng 6-12 tháng",
  "1/2 tiền cọc",
  "30-40 mét vuông",
  "máy lạnh chạy 24h",
  "giờ tự do 24h",
  "24/24",
  "địa chỉ 12/5 Nguyễn Trãi",
  "ở 45/3 Lê Lợi",
  "mình tên Mai",
  "gần chợ Mai",
  "tin thứ 2 được đó",
  "lựa chọn thứ 3",
  "cái thứ 2",
  "lầu 3 sáng",
  "có 2 toilet, 1 sáng",
])("review: không phải ngày giờ: %s", (text) => expect(parseWhen(text, now)).toBeNull());

// Same grammar with different numbers, clause order, accents and housing details.
test.each([
  ["Mình ghé xem phòng 8g tối chủ nhật nhé", "2026-12-20", "20:00"],
  ["qua căn t3 lúc 10h sáng", "2026-12-22", "10:00"],
  ["Hẹn sáng nay 11h, phòng có cửa sổ chứ?", "2026-12-17", "11:00"],
  ["tuan toi chu nhat luc 2 gio chieu", "2026-12-27", "14:00"],
  ["thứ hai của tuần tới 8h sáng", "2026-12-21", "08:00"],
  ["sáng ngày mốt 8h45p", "2026-12-19", "08:45"],
  ["ngay mot 7g toi", "2026-12-19", "19:00"],
  ["ngay 7 thang 1 nam 2027 luc 4g chieu", "2027-01-07", "16:00"],
  ["xem nhà từ 4g đến 6g chiều ngày 21 tháng 12", "2026-12-21", "16:00"],
  ["sáng mai khoảng 8–9h", "2026-12-18", "08:00"],
  ["ngày 22/12 từ 4 giờ kém 10 đến 5 giờ chiều", "2026-12-22", "15:50"],
] as const)("tổng quát hóa: %s", (text, date, time) => {
  expect(parseWhen(text, now)).toMatchObject({ from: date, to: date, time });
  expect(parseWhen(text, now)?.issue).toBeUndefined();
});
test.each([
  "4-6 phòng ngủ",
  "nuôi 2-4 con mèo",
  "trả 1/3 tiền thuê",
  "hợp đồng 3–6 tháng",
  "cọc 2/3 tháng",
  "địa chỉ 7/9 phố giả lập",
  "xem nhà số 21/8",
  "xem tin thứ 4",
  "phương án thứ 6",
  "ở lầu 4 sáng thoáng",
  "máy chạy 12h",
  "suốt 8 giờ",
  "2 tới",
  "một phòng ngủ",
  "nhà một tầng",
  "tôi quen chị Mai",
  "gần trường Mai",
  "có 3 phòng, 2 sáng",
])("ngữ cảnh âm bổ sung: %s", (text) => expect(parseWhen(text, now)).toBeNull());
test.each(["ngày 31 tháng 2", "mùng 29 tháng 2 năm 2027", "3 giờ kém 65", "từ 9h đến 25h sáng"])(
  "giữ kiểm tra hợp lệ với ngữ pháp mới: %s",
  (text) => expect(parseWhen(text, now)?.issue).toBe("invalid"),
);
test.each(["NFC", "NFD"] as const)("giữ trích dẫn và phân biệt dấu sau sửa %s", (form) => {
  const quote = "TỪ  3g ĐẾN 5g CHIỀU NGÀY MỐT".normalize(form);
  expect(parseWhen(`Mình ghé ${quote} nhé`, now)).toEqual({
    from: "2026-12-19",
    to: "2026-12-19",
    time: "15:00",
    quote,
  });
  expect(parseWhen("mình tên Mai, mái che tốt, tôi ở lầu 3".normalize(form), now)).toBeNull();
});

test.each([
  ["Hẹn 9h 2 phòng ngủ vẫn còn chứ?", "09:00", "9h"],
  ["qua nhà 10 giờ 3 người nhé", "10:00", "10 giờ"],
  ["15h30 phòng vẫn còn không", "15:30", "15h30"],
  ["hẹn hai mươi mốt giờ", "21:00", "hai mươi mốt giờ"],
  ["Hẹn lúc 9h 05 phút, 2 phòng ngủ nhé", "09:05", "9h 05 phút"],
])("không nhầm phút với số đếm và giữ số viết bằng chữ: %s", (text, time, quote) => {
  expect(parseWhen(text, now)).toEqual({ time, quote });
});
test.each(["mục thứ 2", "kết quả thứ 5", "ở tầng hai mươi mốt", "một người tới", "giá hai mươi mốt triệu"])(
  "không nhận từ số đếm làm ngày tương đối: %s",
  (text) => expect(parseWhen(text, now)).toBeNull(),
);

test("phân biệt số một không dấu đứng trong ngữ pháp giờ", () => {
  expect(parseWhen("mot ruoi chieu", now)).toEqual({ time: "13:30", quote: "mot ruoi chieu" });
});
test.each(["thứ 7 sáng", "ngày 19 tháng 12 sáng"])("không lấy số trong ngày làm giờ: %s", (text) => {
  expect(parseWhen(text, now)).toMatchObject({ from: "2026-12-19", to: "2026-12-19" });
  expect(parseWhen(text, now)?.time).toBeUndefined();
});
test.each(["tin thứ 2 tối", "căn thứ 3 sáng"])("không lấy số thứ tự làm giờ: %s", (text) =>
  expect(parseWhen(text, now)).toBeNull(),
);

test.each([
  ["ok đặt giúp mình 15:00 ngày 19/12", "2026-12-19", "15:00", "15:00 ngày 19/12"],
  ["15:00 ngày 19/12", "2026-12-19", "15:00", "15:00 ngày 19/12"],
  ["15h ngày 19/12", "2026-12-19", "15:00", "15h ngày 19/12"],
  ["15:00 thứ 7", "2026-12-19", "15:00", "15:00 thứ 7"],
  ["10h30, 19/12", "2026-12-19", "10:30", "10h30, 19/12"],
  ["lúc 9h ngày mai", "2026-12-18", "09:00", "9h ngày mai"],
  ["15:00 19/12/2026", "2026-12-19", "15:00", "15:00 19/12/2026"],
  ["19/12 lúc 15:00", "2026-12-19", "15:00", "19/12 lúc 15:00"],
  ["15h ngày 19 tháng 12", "2026-12-19", "15:00", "15h ngày 19 tháng 12"],
  ["08:45 22/12", "2026-12-22", "08:45", "08:45 22/12"],
  ["22/12 08:45", "2026-12-22", "08:45", "22/12 08:45"],
  ["17 giờ 05 phút ngày 7 tháng 1", "2027-01-07", "17:05", "17 giờ 05 phút ngày 7 tháng 1"],
])("kết hợp đủ ngày giờ ở cả hai thứ tự: %s", (input, date, time, quote) => {
  expect(parseWhen(input, now)).toEqual({ from: date, to: date, time, quote });
  expect(input).toContain(quote);
});
test.each(["NFC", "NFD"] as const)("trích dẫn nguyên văn giờ trước ngày dạng %s", (form) => {
  const quote = "08:45  NGÀY  22/12".normalize(form);
  const input = `Mình tới ${quote} nhé`;
  expect(parseWhen(input, now)).toEqual({ from: "2026-12-22", to: "2026-12-22", time: "08:45", quote });
  expect(input).toContain(parseWhen(input, now)!.quote);
});
test.each(["2026-12-19", "123/12", "12/3/4/2026"])("không lấy một phần chuỗi ngày dạng khác: %s", (input) =>
  expect(parseWhen(input, now)).toBeNull(),
);

test.each(["căn thứ 2", "căn thứ 3", "căn hộ thứ hai", "tin thứ ba", "lựa chọn thứ 2", "phương án thứ 3", "căn số 2"])(
  "số thứ tự không phải ngày dù đang đặt lịch: %s",
  (ref) => {
    expect(parseWhen(`đặt lịch xem ${ref}`, now)).toBeNull();
    expect(parseWhen(`đặt lịch xem ${ref} thứ 7 này`, now)).toEqual({
      from: "2026-12-19",
      to: "2026-12-19",
      quote: "thứ 7 này",
    });
    expect(parseWhen(`thứ 7 này đặt lịch xem ${ref}`, now)).toEqual({
      from: "2026-12-19",
      to: "2026-12-19",
      quote: "thứ 7 này",
    });
  },
);
test("thứ 2 riêng vẫn là thứ hai; giữ nguyên giờ và trích dẫn sau tham chiếu", () => {
  expect(parseWhen("thứ 2", now)).toEqual({ from: "2026-12-21", to: "2026-12-21", quote: "thứ 2" });
  expect(parseWhen("đặt lịch xem căn thứ 2 THỨ  BẢY này lúc 3h chiều", now)).toEqual({
    from: "2026-12-19",
    to: "2026-12-19",
    time: "15:00",
    quote: "THỨ  BẢY này lúc 3h chiều",
  });
});

test.each([
  ["thứ 7 tuần trước", "2026-12-12"],
  ["hôm qua", "2026-12-16"],
  ["ngày 10/12", "2026-12-10"],
  ["ngày 10/11", "2026-11-10"],
  ["thứ 3 tuần này", "2026-12-15"],
])("ngày đã qua giữ cờ past: %s", (input, date) => {
  expect(parseWhen(input, now)).toMatchObject({ from: date, to: date, issue: "past" });
});
test("khoảng ngày giữ đủ hai đầu và từ chối khoảng đảo ngược", () => {
  expect(parseWhen("từ 19/12 đến 20/12", now)).toMatchObject({ from: "2026-12-19", to: "2026-12-20" });
  expect(parseWhen("từ 20/12 đến 19/12", now)?.issue).toBe("invalid");
});

test("tuần trước đứng riêng giữ cả tuần", () => {
  expect(parseWhen("đặt lịch xem căn tốt nhất tuần trước", now)).toMatchObject({
    from: "2026-12-07",
    to: "2026-12-13",
    issue: "past",
  });
});
