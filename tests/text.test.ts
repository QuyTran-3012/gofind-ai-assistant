import { expect, test } from "vitest";
import { fold, readNumber } from "@/lib/text";

test.each([
  ["  ĐƯỜNG\t Nguyễn   Trãi\n", "duong nguyen trai"],
  ["Đặng".normalize("NFD"), "dang"],
  ["", ""],
  ["  \n\t", ""],
])("chuẩn hóa %s", (input, expected) => expect(fold(input)).toBe(expected));

test.each([
  ["hai mươi lăm", 25],
  ["bảy mươi tư", 74],
  ["mười một", 11],
  ["một trăm lẻ tám", 108],
  ["12,75", 12.75],
  ["12.750.000", 12_750_000],
])("đọc số %s", (input, expected) => expect(readNumber(input)).toBe(expected));
