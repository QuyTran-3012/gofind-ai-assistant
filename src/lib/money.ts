import { fold, readNumber } from "./text";

export type MoneyMatch = {
  min?: number;
  max?: number;
  approx: boolean;
  quote: string;
  issue?: "no_unit" | "out_of_range" | "period" | "ambiguous_fraction";
};

type Token = { text: string; start: number; end: number };
type Direction = "min" | "max";
type NumberPart = { value: number; end: number };
type Amount = NumberPart & { unit?: number; pair?: number; ambiguous?: boolean };
type Context = { end: number; approx: boolean; direction?: Direction };

const digits = [
  ["không"],
  ["một", "mốt"],
  ["hai"],
  ["ba"],
  ["bốn", "tư"],
  ["năm", "lăm"],
  ["sáu"],
  ["bảy", "bẩy"],
  ["tám"],
  ["chín"],
];
const units: [number, string[]][] = [
  [1_000_000_000, ["tỷ", "tỉ", "tỏi"]],
  [1_000_000, ["triệu", "tr", "củ"]],
  [1_000, ["nghìn", "ngàn", "k"]],
  [1, ["đồng", "đ", "vnd"]],
];
// Longest phrases come first so negation is consumed with its comparator.
export const lessComparatives = ["ít hơn", "kém hơn", "thấp hơn", "rẻ hơn", "nhỏ hơn", "bé hơn", "kém"];
const prefixes: [string, Direction | "approx" | "context"][] = [
  ...lessComparatives.flatMap(
    (words) =>
      [
        [`không ${words}`, "min"],
        [`ko ${words}`, "min"],
      ] as [string, Direction][],
  ),
  ["không vượt quá", "max"],
  ["đừng vượt quá", "max"],
  ["đừng quá", "max"],
  ["không dưới", "min"],
  ["ko dưới", "min"],
  ["không trên", "max"],
  ["ko trên", "max"],
  ["không quá", "max"],
  ["ko quá", "max"],
  ...lessComparatives.map((words) => [words, "max"] as [string, Direction]),
  ["tối thiểu", "min"],
  ["ít nhất", "min"],
  ["tối đa", "max"],
  ["ngân sách", "context"],
  ["giá", "context"],
  ["tầm", "approx"],
  ["khoảng", "approx"],
  ["từ", "min"],
  ["trên", "min"],
  ["hơn", "min"],
  ["min", "min"],
  ["dưới", "max"],
  ["max", "max"],
];
const suffixes: [string, Direction][] = [
  ["trở lên", "min"],
  ["đổ lên", "min"],
  ["trở xuống", "max"],
  ["đổ lại", "max"],
];

/** Accents constrain meaning per word; missing accents remain accepted. */
function is(token: Token | undefined, ...words: string[]): boolean {
  if (!token) return false;
  const word = token.text.normalize("NFC").toLowerCase();
  return words.some((expected) => word === expected || (word === fold(word) && word === fold(expected)));
}

function phrase(tokens: Token[], start: number, words: string): number | null {
  const parts = words.split(" ");
  return parts.every((word, offset) => is(tokens[start + offset], word)) ? start + parts.length : null;
}

function digit(token: Token | undefined): number | undefined {
  const index = digits.findIndex((words) => is(token, ...words));
  return index < 0 ? undefined : index;
}

/** Number grammar keeps adjacent digits ("hai ba") separate from "mười hai". */
function numberAt(tokens: Token[], start: number): NumberPart | null {
  const token = tokens[start];
  if (!token) return null;
  if (/^\d/.test(token.text)) return { value: readNumber(token.text), end: start + 1 };
  let end = start;
  let value = 0;
  const first = digit(tokens[end]);
  if (first !== undefined && is(tokens[end + 1], "trăm")) {
    value = first * 100;
    end += 2;
    if (is(tokens[end], "linh", "lẻ")) end++;
  }
  const tens = digit(tokens[end]);
  if (tens !== undefined && is(tokens[end + 1], "mươi")) {
    value += tens * 10;
    end += 2;
    const last = digit(tokens[end]);
    if (last !== undefined) {
      value += last;
      end++;
    }
  } else if (is(tokens[end], "mười")) {
    value += 10;
    end++;
    const last = digit(tokens[end]);
    if (last !== undefined) {
      value += last;
      end++;
    }
  } else if (tens !== undefined) {
    value += tens;
    end++;
  }
  return end > start ? { value, end } : null;
}

function unitAt(tokens: Token[], start: number): number | undefined {
  return units.find(([, words]) => is(tokens[start], ...words))?.[0];
}

function contextAt(tokens: Token[], start: number): Context {
  let end = start;
  let approx = false;
  let direction: Direction | undefined;
  while (end < tokens.length) {
    const found = prefixes.find(([words, kind]) => {
      if (phrase(tokens, end, words) === null) return false;
      // Unaccented "tam muoi" is eighty, while "tam 12" is approximate.
      return !(
        kind === "approx" &&
        is(tokens[end], "tám") &&
        (unitAt(tokens, end + 1) !== undefined || is(tokens[end + 1], "mười", "mươi"))
      );
    });
    if (!found) break;
    end = phrase(tokens, end, found[0])!;
    if (found[1] === "approx") approx = true;
    else if (found[1] !== "context") direction = found[1];
  }
  return { end, approx, direction };
}

function separatorAt(tokens: Token[], start: number): boolean {
  return is(tokens[start], "đến", "tới", "-", "–", "—");
}

function fractionCanEnd(tokens: Token[], end: number): boolean {
  return (
    !tokens[end] ||
    /^[,.;!?/]$/.test(tokens[end].text) ||
    separatorAt(tokens, end) ||
    (is(tokens[end], "một", "mỗi", "1", "theo") && is(tokens[end + 1], "ngày", "tuần", "năm", "tháng")) ||
    suffixes.some(([words]) => phrase(tokens, end, words) !== null) ||
    is(tokens[end], "thôi", "nhé", "nha")
  );
}

function amountAt(tokens: Token[], start: number): Amount | null {
  const number = numberAt(tokens, start);
  if (!number) return null;
  let { value, end } = number;
  // Spoken shorthand for an interval uses two single digit words and one unit.
  const pair = number.end === start + 1 && digit(tokens[start]) !== undefined ? digit(tokens[end]) : undefined;
  if (pair !== undefined && unitAt(tokens, end + 1) !== undefined) {
    const unit = unitAt(tokens, end + 1)!;
    return { value: value * unit, pair: pair * unit, unit, end: end + 2 };
  }
  const unit = unitAt(tokens, end);
  if (unit === undefined) return number;
  value *= unit;
  end++;
  let lastUnit = unit;
  let ambiguous = false;
  while (lastUnit > 1) {
    if (is(tokens[end], "rưỡi")) {
      value += lastUnit / 2;
      end++;
      break;
    }
    const tail = numberAt(tokens, end);
    if (!tail) break;
    const smallerUnit = unitAt(tokens, tail.end);
    if (smallerUnit !== undefined && smallerUnit < lastUnit) {
      value += tail.value * smallerUnit;
      end = tail.end + 1;
      lastUnit = smallerUnit;
    } else {
      const attached = tokens[end].start === tokens[end - 1].end;
      if (
        smallerUnit === undefined &&
        Number.isInteger(tail.value) &&
        tail.value >= 0 &&
        (attached || fractionCanEnd(tokens, tail.end))
      ) {
        ambiguous = !attached && tail.value >= 10;
        value += Number(`0.${tail.value}`) * lastUnit;
        end = tail.end;
      }
      break;
    }
  }
  return { value, end, unit, ambiguous };
}

function suffixAt(tokens: Token[], start: number): { end: number; direction?: Direction; wrongPeriod: boolean } {
  let end = start;
  let direction: Direction | undefined;
  const marker = is(tokens[end], "/", "mỗi", "một", "1", "theo", "trên") ? end + 1 : end;
  const period = is(tokens[marker], "ngày", "tuần", "năm", "tháng");
  const wrongPeriod = period && !is(tokens[marker], "tháng");
  if (period) end = marker + 1;
  const suffix = suffixes.find(([words]) => phrase(tokens, end, words) !== null);
  if (suffix) {
    end = phrase(tokens, end, suffix[0])!;
    direction = suffix[1];
  }
  while (is(tokens[end], "thôi", "nhé", "nha")) end++;
  return { end, direction, wrongPeriod };
}

/** A preceding count label cannot supply the unmarked endpoint of a price range. */
function followsCount(tokens: Token[], start: number): boolean {
  return is(tokens[start - 1], "quận", "huyện", "phường", "tầng", "phòng", "căn", "số", "ngõ", "hẻm");
}

export function parseMoney(text: string): MoneyMatch[] {
  const tokens: Token[] = Array.from(
    text.matchAll(/\d{1,3}(?:[.,]\d{3})+(?!\d)|\d+(?:[.,]\d+)?|[\p{L}\p{M}]+|[^\s]/gu),
    (match) => ({
      text: match[0],
      start: match.index,
      end: match.index + match[0].length,
    }),
  );
  const matches: MoneyMatch[] = [];
  for (let start = 0; start < tokens.length;) {
    // Do not start an amount inside a word or identifier.
    if (start > 0 && tokens[start - 1].end === tokens[start].start && /[\p{L}\p{M}]/u.test(tokens[start - 1].text)) {
      start++;
      continue;
    }
    const context = contextAt(tokens, start);
    const negative =
      is(tokens[context.end], "-", "−", "âm") && !(context.end === start && /^\d/.test(tokens[start - 1]?.text ?? ""));
    const first = amountAt(tokens, context.end + Number(negative));
    if (!first || (first.unit === undefined && followsCount(tokens, context.end))) {
      start++;
      continue;
    }
    if (first.unit === 1000 && is(tokens[first.end], "căn")) {
      start = first.end;
      continue;
    }
    let ambiguous = first.ambiguous;
    let end = first.end;
    let low: number | undefined;
    let high = first.value;
    let hasUnit = first.unit !== undefined;
    let approx = context.approx;
    if (first.pair !== undefined) {
      low = first.value;
      high = first.pair;
    } else if (separatorAt(tokens, end)) {
      const secondContext = contextAt(tokens, end + 1);
      const second = amountAt(tokens, secondContext.end);
      if (second) {
        const sharedUnit = first.unit ?? second.unit ?? 1;
        low = first.unit === undefined ? first.value * sharedUnit : first.value;
        high = second.unit === undefined ? second.value * sharedUnit : second.value;
        hasUnit ||= second.unit !== undefined;
        approx ||= secondContext.approx;
        ambiguous ||= second.ambiguous;
        end = second.end;
      }
    }
    // Bare values are money only with an explicit price context. Large bare values
    // already express VND; a small bare value needs a unit rather than a guess.
    if (!hasUnit && (context.end === start || !fractionCanEnd(tokens, end))) {
      start++;
      continue;
    }
    const missingUnit = !hasUnit && (high < 1_000_000 || (low !== undefined && low < 1_000_000));
    const suffix = suffixAt(tokens, end);
    end = suffix.end;
    const value: MoneyMatch = {
      approx,
      quote: text.slice(tokens[start].start, tokens[end - 1].end),
    };
    if (negative) value.issue = "out_of_range";
    else if (suffix.wrongPeriod) value.issue = "period";
    else if (ambiguous) value.issue = "ambiguous_fraction";
    else if (missingUnit) value.issue = "no_unit";
    else {
      if (low !== undefined) {
        value.min = Math.round(Math.min(low, high));
        value.max = Math.round(Math.max(low, high));
      } else value[suffix.direction ?? context.direction ?? "max"] = Math.round(high);
      if (
        [value.min, value.max].some(
          (v) => v !== undefined && (!Number.isSafeInteger(v) || v < 1_000_000 || v > 200_000_000),
        )
      )
        value.issue = "out_of_range";
    }
    matches.push(value);
    start = end;
  }
  return matches;
}
