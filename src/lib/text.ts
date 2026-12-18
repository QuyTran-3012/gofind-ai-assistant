export function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").replace(/[đĐ]/g, "d").toLowerCase().replace(/\s+/g, " ").trim();
}

/** Read an identified number token, never search prose. */
export function readNumber(s: string): number {
  const text = fold(s);
  if (/^\d/.test(text)) {
    if (/^[1-9]\d{0,2}(?:[.,]\d{3})+$/.test(text)) return Number(text.replace(/[.,]/g, ""));
    return Number(text.replace(",", "."));
  }
  const digits: Record<string, number> = {
    khong: 0,
    mot: 1,
    hai: 2,
    ba: 3,
    bon: 4,
    tu: 4,
    nam: 5,
    lam: 5,
    sau: 6,
    bay: 7,
    tam: 8,
    chin: 9,
  };
  let total = 0;
  let digit = 0;
  for (const word of text.split(" ")) {
    if (word === "tram") {
      total += digit * 100;
      digit = 0;
    } else if (word === "muoi") {
      total += (digit || 1) * 10;
      digit = 0;
    } else if (word !== "linh" && word !== "le") digit = digits[word] ?? NaN;
  }
  return total + digit;
}
