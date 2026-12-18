import { expect, test } from "vitest";
import { hasPhone, maskDeep, maskText } from "@/lib/phone";

// All contact numbers are synthetic; retain the plan's formats, not its numbers.
test.each([
  "0900000567",
  "0900 000 567",
  "0900.000.567",
  "0900-000-567",
  "(090) 000 0567",
  "+84 900 000 567",
  "+84900000567",
  "84900000567",
  "\uff10\uff19\uff10\uff10\uff10\uff10\uff10\uff15\uff16\uff17",
  "090\u200b0000567",
  "O9O0000567",
  "không chín không không không không không năm sáu bảy",
  "0900 không không không 567",
])("che %s", (s) => {
  expect(maskText(`Gọi ${s} nhé`)).toBe("Gọi 090****567 nhé");
  expect(hasPhone(s)).toBe(true);
});

test.each([
  "12.500.000đ",
  "19/12/2026 09:00",
  "2026-12-19T09:00:00+07:00",
  "62 m2, 2PN, tầng 10",
  "09/12/2026 15:00",
  "9.050.000 - 9.500.000",
  "từ 8.030.000 đến 8.500.000",
  "Cọc 1.030.000.000đ",
  "10 triệu 2026-12-19 15:00",
])("giữ giá, ngày và số đếm: %s", (s) => {
  expect(maskText(s)).toBe(s);
  expect(hasPhone(s)).toBe(false);
});

test("giấy tờ và email được che trước số điện thoại", () => {
  expect(maskText("079000000000, a@b.vn")).toBe("[đã che giấy tờ], [đã che email]");
  expect(hasPhone("079000000000, a@b.vn")).toBe(false);
});

test("che lại không đổi và không nhận phần đã che là số mới", () => {
  const masked = maskText("0900000567, 079000000000, a@b.vn");
  expect(maskText(masked)).toBe(masked);
  expect(hasPhone(masked)).toBe(false);
});

test("hai số liền nhau", () => {
  expect(maskText("0900000567 0900000321")).toBe("090****567 090****321");
});

test.each([
  ["090000567 0900000321", "090****567 090****321"],
  ["0900000567 090000321", "090****567 090****321"],
  ["10 0900 000 5672", "10 090****5672"],
])("xét cả phần trước và phần sau số đã tìm: %s", (s, expected) => {
  expect(maskText(s)).toBe(expected);
  expect(hasPhone(s)).toBe(true);
});

test("không ghép phần nhìn thấy của số đã che với số đếm bên cạnh", () => {
  const input = "0900000090 0000567";
  const masked = "090****090 0000567";
  expect(maskText(input)).toBe(masked);
  expect(maskText(masked)).toBe(masked);
  expect(hasPhone(masked)).toBe(false);
  // A mask-like suffix never hides a raw phone written immediately before it.
  expect(maskText("0900000567****321")).toBe("090****567****321");
  expect(maskText("090****0900000567")).toBe("090****090****567");
});

test.each(["62m2", "LH 24/7", "Giá 11.500.000 -", "Tầng 5", "Nuôi mèo được không", "Năm 2026", "Ngày 2026-12-09"])(
  "có số khác đứng trước: %s",
  (pre) => {
    for (const p of ["0900000567", "0900 000 567", "+84 (0) 900 000 567", "0084 900 000 567"]) {
      const input = `${pre} ${p} 2 phòng`;
      expect(maskText(input)).toBe(`${pre} 090****567 2 phòng`);
      expect(hasPhone(input)).toBe(true);
    }
  },
);

test("dính liền số khác vẫn che", () => {
  expect(maskText("Zalo 50900000567")).toBe("Zalo 5090****567");
});

test("số bàn và số viết như tiền", () => {
  expect(maskText("028 0000 0234")).toBe("028****234");
  expect(maskText("84.900.000.567")).toBe("090****567");
});

test.each([
  ["Nhắn giúp qua Zalo: (0900) 000-567, buổi tối nhé.", "Nhắn giúp qua Zalo: 090****567, buổi tối nhé."],
  ["Số dự phòng (+84 (0) 900 000 567).", "Số dự phòng 090****567."],
  ["Liên hệ 0084900000567 hoặc 0084 (0) 900 000 321.", "Liên hệ 090****567 hoặc 090****321."],
  ["Gọi 84 0 900 000 567 sau giờ làm.", "Gọi 090****567 sau giờ làm."],
  ["Nhà 62m2, tầng 2 (0900000567), giá 9.050.000đ.", "Nhà 62m2, tầng 2 090****567, giá 9.050.000đ."],
  ["Tầng 10 090 000 0567 15h mới nghe máy.", "Tầng 10 090****567 15h mới nghe máy."],
  ["Số liên hệ 09000005670900000321.", "Số liên hệ 090****567090****321."],
  ["Mã căn 44440900000567", "Mã căn 4444090****567"],
  ["0900000567 / 0900000321", "090****567 / 090****321"],
  ["0900000567:0900000321", "090****567:090****321"],
  ["090 000 567", "090****567"],
  ["02 800 0234", "028****234"],
  ["KHONG CHIN KHONG KHONG KHONG KHONG KHONG NAM SAU BAY", "090****567"],
  ["không chín không không không không mốt tư lăm bẩy", "090****457"],
  ["không chín không không không không không năm sáu bảy".normalize("NFD"), "090****567"],
  ["0900\u2014000\u2013567", "090****567"],
  ["0900\n000\t567", "090****567"],
  ["0900\u00a0000\u202f567", "090****567"],
  ["090\u200b0\u200c0\u200d0\u20600\ufeff567", "090****567"],
  ["0900\u00ad000\u034f567", "090****567"],
  ["\u0660\u0669\u0660\u0660\u0660\u0660\u0660\u0665\u0666\u0667", "090****567"],
  ["\u06f0\u06f9\u06f0\u06f0\u06f0\u06f0\u06f0\u06f5\u06f6\u06f7", "090****567"],
  ["\u{1d7d8}\u{1d7e1}\u{1d7d8}\u{1d7d8}\u{1d7d8}\u{1d7d8}\u{1d7d8}\u{1d7dd}\u{1d7de}\u{1d7df}", "090****567"],
  ["09\uff100\u06600\u06f0\uff156\uff17", "090****567"],
])("cách viết thực tế: %s", (input, expected) => {
  expect(maskText(input)).toBe(expected);
  expect(hasPhone(input)).toBe(true);
  expect(maskText(expected)).toBe(expected);
  expect(hasPhone(expected)).toBe(false);
});

test.each(["03", "05", "07", "08", "09"])("mọi đầu di động hợp lệ: %s", (prefix) => {
  const local = `${prefix}00000567`;
  for (const input of [local, `+84 ${local.slice(1)}`, `0084 ${local.slice(1)}`]) {
    expect(maskText(input)).toBe(`${local.slice(0, 3)}****567`);
    expect(hasPhone(input)).toBe(true);
  }
});

test.each(["024 0000 0567", "+84 28 0000 0567", "0084 (0) 28 0000 0567"])("đầu số bàn: %s", (s) => {
  expect(maskText(s)).toBe(`${s.includes("24") ? "024" : "028"}****567`);
  expect(hasPhone(s)).toBe(true);
});

test.each([" ", ".", "-", "\u200b", "\u2060", "\ufeff", "\u202f"])("mỗi chữ số ngăn bằng %j", (separator) => {
  for (const digits of [
    "0900000567",
    "\uff10\uff19\uff10\uff10\uff10\uff10\uff10\uff15\uff16\uff17",
    "\u0660\u0669\u0660\u0660\u0660\u0660\u0660\u0665\u0666\u0667",
    "\u{1d7d8}\u{1d7e1}\u{1d7d8}\u{1d7d8}\u{1d7d8}\u{1d7d8}\u{1d7d8}\u{1d7dd}\u{1d7de}\u{1d7df}",
  ]) {
    const phone = Array.from(digits).join(separator);
    const input = `Căn 2PN, 62m2. Số liên hệ ${phone}, thuê 9.050.000đ.`;
    expect(maskText(input)).toBe("Căn 2PN, 62m2. Số liên hệ 090****567, thuê 9.050.000đ.");
    expect(hasPhone(input)).toBe(true);
  }
});

test.each([
  "",
  "Không có số liên hệ",
  "Thuê 9 triệu, cọc 2 tháng, điện 3.500đ/kWh",
  "Hẹn 09:00 ngày 09/01/2027 hoặc 2027-01-09T09:00:00+07:00",
  "Giá từ 9,050,000 đến 10,030,000 đồng",
  "Cọc 2.090.000.000đ",
  "Tầng 2, phòng 090, mã 0567",
  "0900/000/567",
  "0900:000:567",
  "0900 và 000 567",
  "0120000567",
  "0400000567",
  "0600000567",
  "900000567",
  "09000056",
  "090****567",
  "Không quá chín triệu năm trăm nghìn",
  "O là chữ cái, không là số 0",
  "Năm 2026-12-09 gọi lại lúc 09:00",
  "Giá 9.050.000đ 2 phòng 60m2",
])("không suy diễn số điện thoại: %s", (s) => {
  expect(maskText(s)).toBe(s);
  expect(hasPhone(s)).toBe(false);
});

test("dãy giấy tờ đúng 12 chữ số, kể cả Unicode, được ưu tiên", () => {
  expect(maskText("CCCD \uff10\uff17\uff19\uff10\uff10\uff10\uff10\uff10\uff10\uff10\uff10\uff10; 079000000001.")).toBe(
    "CCCD [đã che giấy tờ]; [đã che giấy tờ].",
  );
  // A 12-digit run takes the documented ID precedence even with a phone-like prefix.
  expect(maskText("840900000567")).toBe("[đã che giấy tờ]");
  expect(maskText("Mã 1111111111111")).toBe("Mã 1111111111111");
});

test.each([
  ["Gửi tới Demo.Name+rent@example.test nhé.", "Gửi tới [đã che email] nhé."],
  ["<demo_0900000567@sub.example.test>", "<[đã che email]>"],
  ["a@b.vn; b@example.test; gọi 0900000567", "[đã che email]; [đã che email]; gọi 090****567"],
])("email và điện thoại cùng câu: %s", (s, expected) => expect(maskText(s)).toBe(expected));

test("maskDeep che các chuỗi lồng nhau mà không sửa đầu vào", () => {
  const input = {
    title: "Phòng 0900000567",
    contact: { phone: "+84 900 000 321", email: "a@b.vn" },
    details: ["CCCD 079000000000", null, 62, true, ["0900 000 567"]],
    missing: undefined,
  };
  expect(maskDeep(input)).toEqual({
    title: "Phòng 090****567",
    contact: { phone: "090****321", email: "[đã che email]" },
    details: ["CCCD [đã che giấy tờ]", null, 62, true, ["090****567"]],
    missing: undefined,
  });
  expect(input.contact.phone).toBe("+84 900 000 321");
  expect(input.details[0]).toBe("CCCD 079000000000");
  expect(maskDeep("0900000567")).toBe("090****567");
  for (const value of [null, undefined, 0, false]) expect(maskDeep(value)).toBe(value);
});

test("maskDeep che tên trường và giữ tham chiếu chung, vòng lặp", () => {
  const child = { phone: "0900000567" };
  const input: Record<string, unknown> = { "0900000321": child, other: child };
  input.self = input;
  const result = maskDeep(input);
  expect(result["090****321"]).toEqual({ phone: "090****567" });
  expect(result.other).toBe(result["090****321"]);
  expect(result.self).toBe(result);
  expect(result).not.toBe(input);
  expect(child.phone).toBe("0900000567");
});

test("maskDeep giữ trường __proto__ như dữ liệu thường", () => {
  const input = JSON.parse('{"__proto__":{"phone":"0900000567"}}') as Record<string, unknown>;
  const result = maskDeep(input);
  expect(Object.hasOwn(result, "__proto__")).toBe(true);
  expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
  expect(result.__proto__).toEqual({ phone: "090****567" });
});

test.each(["09OO.OOO.567", "0900 OOO 567", "O9OO OOO 567", "o9oo ooo 567", "O 9OO OOO 567"])(
  "nhóm toàn chữ O vẫn là các số không: %s",
  (phone) => {
    expect(maskText(`Gọi ${phone} nhé`)).toBe("Gọi 090****567 nhé");
    expect(hasPhone(phone)).toBe(true);
  },
);

test.each(["\u20e3", "\ufe0f\u20e3"])("chữ số keycap dùng %j", (suffix) => {
  const phone = Array.from("0900000567", (digit) => digit + suffix).join("");
  expect(maskText(`Gọi ${phone} nhé`)).toBe("Gọi 090****567 nhé");
  expect(hasPhone(phone)).toBe(true);
});

test.each([
  "\uff10\uff19\uff10\uff10\uff0e\uff10\uff10\uff10\uff0e\uff15\uff16\uff17",
  "\uff08\uff10\uff19\uff10\uff09 \uff10\uff10\uff10 \uff10\uff15\uff16\uff17",
  "\uff08\uff10\uff19\uff10\uff10\uff0e\uff10\uff10\uff10\uff0e\uff15\uff16\uff17\uff09",
])("số và dấu câu toàn khổ: %s", (phone) => {
  expect(maskText(`Gọi ${phone} nhé`)).toBe("Gọi 090****567 nhé");
  expect(hasPhone(phone)).toBe(true);
});

test.each([",", "*", "_", "\u2022", "\u00b7", "\uff0e"])("thêm dấu ngăn %j", (sep) => {
  const phone = ["0900", "000", "567"].join(sep);
  expect(maskText(`LH ${phone}, nhà có 2, 3, 5 tầng`)).toBe("LH 090****567, nhà có 2, 3, 5 tầng");
  expect(hasPhone(phone)).toBe(true);
});

test.each([
  "9,050,000",
  "Giá 9,050,000 - 9,500,000",
  "2, 3, 5 tầng",
  "09-12-2026 15h",
  "09.12.2026 15:00",
  "05-07-2026 9h",
  "Hẹn 09-12-2026 15h, xem tầng 2",
  "Năm 2026-12-09 lúc 09:00",
  "Có studio, oto đỗ ngoài, không nuôi chó",
  "09000056 oto 7",
  "09000056 office 7",
])("giữ nguyên giá, ngày giờ và từ thường: %s", (s) => {
  expect(maskText(s)).toBe(s);
  expect(hasPhone(s)).toBe(false);
});

test.each(["09-12-2026 15h", "09.12.2026 15:00", "05-07-2026 9h"])("số sau ngày vẫn phải che: %s", (date) => {
  expect(maskText(`${date} 0900,000,567`)).toBe(`${date} 090****567`);
  expect(hasPhone(`${date} 0900,000,567`)).toBe(true);
});

test.each(["+840900000567", "+84 0900000567", "+840900000321"])(
  "đầu quốc tế có dấu cộng được nhận trước giấy tờ: %s",
  (s) => {
    expect(maskText(s)).toBe(`090****${s.slice(-3)}`);
    expect(hasPhone(s)).toBe(true);
  },
);

test.each([
  "aaaaaaaa-bbbb-4ccc-8ddd-123456789012",
  "00000000-0900-0000-ba00-000000000567",
  "00000000-0900-0000-0000-000000000567",
  "abcdef123456789012abcdef0123456789",
  "abcdef0900ba000567abcdef",
  "1797500000000",
  "1709000000567",
])("maskDeep giữ định danh và timestamp: %s", (metadata) => {
  const value = { id: metadata, nested: [{ value: metadata }], phone: "0900000567" };
  expect(maskDeep(value)).toEqual({ id: metadata, nested: [{ value: metadata }], phone: "090****567" });
  expect(hasPhone(metadata)).toBe(false);
});

test.each([
  ["abcdef0900000567abcdef", "abcdef090****567abcdef"],
  ["abcdef1709000000567abcdef", "abcdef17090****0567abcdef"],
  ["1797500000000 0900_000_567", "1797500000000 090****567"],
  ["abcdef0123456789 0900*000*567", "abcdef0123456789 090****567"],
])("không miễn che điện thoại trong hoặc cạnh định danh: %s", (s, expected) => {
  expect(maskText(s)).toBe(expected);
  expect(hasPhone(s)).toBe(true);
});

test.each([
  "ff2b4430-6840-47b6-974a-20379381088d",
  "0463f147-e4e3-4c51-ac42-c02880099426",
  "aaaaaaaa-bbbb-4ccc-8ddd-090000056700",
  "AAAAAAAA-BBBB-4CCC-ADDD-090000056700",
  "00000000-0000-4000-b000-090000056700",
])("giữ nguyên UUID v4 và vẫn che điện thoại bên cạnh: %s", (uuid) => {
  expect(maskText(uuid)).toBe(uuid);
  expect(hasPhone(uuid)).toBe(false);
  const input = `0900000567 (${uuid}) 0900 000 321`;
  const expected = `090****567 (${uuid}) 090****321`;
  expect(maskText(input)).toBe(expected);
  expect(hasPhone(input)).toBe(true);
  expect(maskText(expected)).toBe(expected);
  expect(hasPhone(expected)).toBe(false);
  expect(maskDeep({ call_id: uuid, retry_of: uuid })).toEqual({ call_id: uuid, retry_of: uuid });
});

test.each([
  ["aaaaaaaa-bbbb-3ccc-8ddd-090000056700", "aaaaaaaa-bbbb-3ccc-8ddd-090****56700"],
  ["aaaaaaaa-bbbb-4ccc-7ddd-090000056700", "aaaaaaaa-bbbb-4ccc-7ddd-090****56700"],
  ["aaaaaaaa-bbbb-4ccc-cddd-090000056700", "aaaaaaaa-bbbb-4ccc-cddd-090****56700"],
  ["aaaaaaa-bbbb-4ccc-8ddd-090000056700", "aaaaaaa-bbbb-4ccc-8ddd-[đã che giấy tờ]"],
  ["aaaaaaaa-bbbb-4ccc-8ddd-09000005670", "aaaaaaaa-bbbb-4ccc-8ddd-090****5670"],
  ["xaaaaaaaa-bbbb-4ccc-8ddd-090000056700", "xaaaaaaaa-bbbb-4ccc-8ddd-[đã che giấy tờ]"],
  ["aaaaaaaa-bbbb-4ccc-8ddd-090000056700x", "aaaaaaaa-bbbb-4ccc-8ddd-[đã che giấy tờ]x"],
  ["éaaaaaaaa-bbbb-4ccc-8ddd-090000056700", "éaaaaaaaa-bbbb-4ccc-8ddd-[đã che giấy tờ]"],
  ["aaaaaaaa-bbbb-4ccc-8ddd-090000056700９", "aaaaaaaa-bbbb-4ccc-8ddd-090****56700９"],
])("UUID sai định dạng hoặc dính chữ số vẫn che như trước: %s", (input, expected) => {
  expect(maskText(input)).toBe(expected);
});

test("ba vẫn là chữ số trong số đọc bằng chữ", () => {
  const phone = "không chín không ba không không không năm sáu bảy";
  expect(maskText(phone)).toBe("090****567");
  expect(hasPhone(phone)).toBe(true);
});
