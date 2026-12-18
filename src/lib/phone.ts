import { fold } from "./text";

type Digit = { value: string; start: number; end: number; group: number; groupLength: number };
type Phone = { from: number; to: number; local: string };
type Replacement = { start: number; end: number; text: string };

const spokenDigits: Record<string, string> = {
  khong: "0",
  mot: "1",
  hai: "2",
  ba: "3",
  bon: "4",
  tu: "4",
  nam: "5",
  lam: "5",
  sau: "6",
  bay: "7",
  tam: "8",
  chin: "9",
};
const decimal = /\p{Nd}/u;
const separatorChars = String.raw`\s.,()*_\p{Pd}\p{Cf}\p{Default_Ignorable_Code_Point}\u2212\u20e3\u2022\u00b7\uff0e\uff08\uff09`;
// eslint-disable-next-line no-misleading-character-class -- combining marks are matched one code point at a time on purpose
const separator = new RegExp(`^[${separatorChars}]+$`, "u");
const prefixes = ["00840", "0084", "840", "84", "0"];
const hexToken =
  /(?<![\p{L}\p{M}\p{N}])(?:[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}|[a-f\d]{8,})(?![\p{L}\p{M}\p{N}])/giu;
const uuidV4 = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;

function hexTokens(s: string): RegExpMatchArray[] {
  return Array.from(s.matchAll(hexToken)).filter((match) => /[a-f-]/i.test(match[0]));
}

/** Unicode decimal blocks contain consecutive sets of ten (including astral digits). */
function asciiDigit(char: string): string {
  if (char === "O" || char === "o") return "0";
  const point = char.codePointAt(0)!;
  let zero = point;
  while (zero > 0 && decimal.test(String.fromCodePoint(zero - 1))) zero--;
  return String((point - zero) % 10);
}

function asciiDigits(s: string): string {
  return Array.from(s, asciiDigit).join("");
}

/** Exact ID runs exclude hex metadata and explicitly international phone numbers. */
function maskOtherContacts(s: string): string {
  const emailsMasked = s.replace(
    /[\p{L}\p{M}\p{N}.!#$%&'*+/=?^_`{|}~-]+@(?:[\p{L}\p{N}](?:[\p{L}\p{M}\p{N}-]*[\p{L}\p{N}])?\.)+[\p{L}]{2,}/gu,
    "[đã che email]",
  );
  const hex = hexTokens(emailsMasked);
  return emailsMasked.replace(/\p{Nd}+/gu, (run: string, offset: number) => {
    if (Array.from(run).length !== 12) return run;
    if (hex.some((match) => offset >= match.index! && offset + run.length <= match.index! + match[0].length))
      return run;
    const international = /^84(?:0?[35789]\d{8}|0?2\d{9})$/.test(asciiDigits(run));
    const plus = /[+\uff0b][\s\p{Cf}\p{Default_Ignorable_Code_Point}]*$/u.test(emailsMasked.slice(0, offset));
    return international && plus ? run : "[đã che giấy tờ]";
  });
}

function dateLength(s: string): number {
  const iso = /^(\p{Nd}{4})-(\p{Nd}{2})-(\p{Nd}{2})(?!\p{Nd})/u.exec(s);
  const local = /^(\p{Nd}{1,2})([-.\uff0e])(\p{Nd}{1,2})\2(\p{Nd}{4})(?!\p{Nd})/u.exec(s);
  if (!iso && !local) return 0;
  const [year, month, day] = (iso ? [iso[1], iso[2], iso[3]] : [local![4], local![3], local![1]]).map((part) =>
    Number(asciiDigits(part)),
  );
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year >= 1000 && month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1]
    ? (iso ?? local)![0].length
    : 0;
}

/** Only at a fresh cluster: a phone's dotted tail can look like a price. */
function moneyLength(s: string): number {
  const money = /^\p{Nd}{1,3}(?:[.,\uff0e]\p{Nd}{3}){2,}(?!\p{Nd})/u.exec(s);
  if (!money) return 0;
  const digits = asciiDigits(money[0].replace(/[.,\uff0e]/g, ""));
  return digits.startsWith("0") || digits.startsWith("84") ? 0 : money[0].length;
}

/** Same-width scan view: metadata letters break clusters, but real digit runs remain scannable. */
function scanText(s: string): string {
  const hex = hexTokens(s);
  let scan = "";
  let end = 0;
  for (const match of hex) {
    // hexTokens already enforces standalone boundaries; UUID digits are metadata too.
    const token = uuidV4.test(match[0]) ? "#".repeat(match[0].length) : match[0].replace(/[a-f-]/gi, "#");
    scan += s.slice(end, match.index) + token;
    end = match.index! + match[0].length;
  }
  scan += s.slice(end);
  // Standalone 13-digit epoch milliseconds must not contribute phone fragments.
  // Check original boundaries as hex letters were replaced in the scan view.
  // Local (0) and international (84/0084) phone prefixes are never exempted.
  scan = scan.replace(/(?<![\p{L}\p{M}\p{N}])\p{Nd}{13}(?![\p{L}\p{M}\p{N}])/gu, (run: string, offset: number) => {
    const digits = asciiDigits(run);
    const glued =
      /[\p{L}\p{M}\p{N}]/u.test(s[offset - 1] ?? "") || /[\p{L}\p{M}\p{N}]/u.test(s[offset + run.length] ?? "");
    const plus = /[+\uff0b][\s\p{Cf}\p{Default_Ignorable_Code_Point}]*$/u.test(s.slice(0, offset));
    return !glued && !plus && !digits.startsWith("0") && !digits.startsWith("84") ? "#".repeat(run.length) : run;
  });
  // '*' is a phone separator, so opaque existing masks must use another marker.
  return scan.replace(/(?<!\p{Nd})(?:\d{3}\*{4}\d{3})+(?!\p{Nd})/gu, (mask) => "#".repeat(mask.length));
}

function clusters(s: string): Digit[][] {
  const result: Digit[][] = [];
  let current: Digit[] = [];
  let group = 0;
  let skipUntil = 0;
  const flush = () => {
    if (current.length) result.push(current);
    current = [];
  };
  // Words are read whole; e.g. "ba" in "ban công" cannot supply a digit.
  // eslint-disable-next-line no-misleading-character-class -- combining marks are matched one code point at a time on purpose
  const tokens = new RegExp(String.raw`[\p{Nd}Oo]*\p{Nd}[\p{Nd}Oo]*|[\p{L}\p{M}]+|[${separatorChars}]+|[\s\S]`, "gu");
  for (const token of s.matchAll(tokens)) {
    const raw = token[0];
    const start = token.index;
    if (start < skipUntil) continue;
    if (separator.test(raw)) continue;
    if (decimal.test(raw) || /^[Oo]+$/.test(raw)) {
      const length = dateLength(s.slice(start)) || (!current.length ? moneyLength(s.slice(start)) : 0);
      if (length) {
        flush();
        skipUntil = start + length;
        continue;
      }
      const chars = Array.from(raw);
      let offset = start;
      for (const char of chars) {
        current.push({
          value: asciiDigit(char),
          start: offset,
          end: offset + char.length,
          group,
          groupLength: chars.length,
        });
        offset += char.length;
      }
      group++;
    } else {
      const word = fold(raw);
      const value = Object.hasOwn(spokenDigits, word) ? spokenDigits[word] : undefined;
      if (value !== undefined) {
        current.push({ value, start, end: start + raw.length, group: group++, groupLength: 1 });
      } else flush();
    }
  }
  flush();
  return result;
}

/** Prefer complete written groups before considering a phone embedded in a long run. */
function findPhone(digits: Digit[], from: number, to: number): Phone | undefined {
  const boundary = (index: number) => index === from || index === to || digits[index - 1].group !== digits[index].group;
  for (const wholeGroups of [true, false]) {
    for (let start = from; start < to; start++) {
      if (!boundary(start) && (wholeGroups || digits[start].groupLength < 10)) continue;
      const head = digits
        .slice(start, Math.min(start + 15, to))
        .map((digit) => digit.value)
        .join("");
      for (const prefix of prefixes) {
        if (!head.startsWith(prefix)) continue;
        const rest = head.slice(prefix.length);
        const tail = /^(?:[35789]\d{8}|2\d{9})/.exec(rest)?.[0];
        if (!tail) continue;
        const end = start + prefix.length + tail.length;
        if (wholeGroups && !boundary(end)) continue;
        return { from: start, to: end, local: `0${tail}` };
      }
    }
  }
  // Also protect a short, otherwise complete cluster or remainder as specified.
  if (to - from === 9) {
    const local = digits
      .slice(from, to)
      .map((digit) => digit.value)
      .join("");
    if (/^0[235789]\d{7}$/.test(local)) return { from, to, local };
  }
  return undefined;
}

function phoneReplacements(s: string): Replacement[] {
  const result: Replacement[] = [];
  const scan = scanText(s);
  for (const digits of clusters(scan)) {
    const pending = [{ from: 0, to: digits.length }];
    while (pending.length) {
      const range = pending.pop()!;
      const phone = findPhone(digits, range.from, range.to);
      if (!phone) continue;
      let start = digits[phone.from].start;
      let end = digits[phone.to - 1].end;
      end += /^[\ufe0f\u20e3]*/u.exec(s.slice(end))![0].length;
      // Absorb a leading '+' or opening parenthesis, preserving surrounding whitespace.
      const leading = /[+(\uff08\uff0b\s\p{Cf}\p{Default_Ignorable_Code_Point}]*$/u.exec(s.slice(0, start))![0];
      const mark = leading.search(/[+(\uff08\uff0b]/u);
      if (mark >= 0) start -= leading.length - mark;
      const closing = /^[\s\p{Cf}\p{Default_Ignorable_Code_Point}]*[)\uff09]/u.exec(s.slice(end));
      if (closing) end += closing[0].length;
      result.push({ start, end, text: `${phone.local.slice(0, 3)}****${phone.local.slice(-3)}` });
      if (phone.from > range.from) pending.push({ from: range.from, to: phone.from });
      if (phone.to < range.to) pending.push({ from: phone.to, to: range.to });
    }
  }
  return result.sort((a, b) => a.start - b.start);
}

export function maskText(s: string): string {
  const prepared = maskOtherContacts(s);
  let result = "";
  let end = 0;
  for (const replacement of phoneReplacements(prepared)) {
    result += prepared.slice(end, replacement.start) + replacement.text;
    end = replacement.end;
  }
  return result + prepared.slice(end);
}

export function hasPhone(s: string): boolean {
  return phoneReplacements(maskOtherContacts(s)).length > 0;
}

/** A declared phone must be redacted even when the free-text recognizer cannot parse it. */
export function knownPhone(phone: string): { masked: string; redact(text: string): string } {
  const raw = phone.trim();
  const digits = asciiDigits((raw.match(/\p{Nd}/gu) ?? []).join(""));
  const normalized = phoneReplacements(raw).find(({ start, end }) => start === 0 && end === raw.length);
  const masked = normalized?.text ?? (digits.length > 6 ? `${digits.slice(0, 3)}****${digits.slice(-3)}` : "****");
  const variants = new Set([digits]);
  const vietnamese = /^(?:0084|84|0)(0?[35789]\d{8}|0?2\d{9})$/.exec(digits);
  if (vietnamese) {
    const national = vietnamese[1].replace(/^0/, "");
    for (const prefix of ["0", "84", "840", "0084", "00840", ""]) variants.add(prefix + national);
  }
  const literal = raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [...variants]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((value) =>
      [...value]
        .map((digit) => `[${digit}${String.fromCodePoint(0xff10 + Number(digit))}]`)
        .join(String.raw`[\s.()\p{Pd}\p{Cf}\u00b7\u2022/_]*`),
    );
  const boundary = digits.length < 7 ? String.raw`[\p{L}\p{N}]` : String.raw`\p{Nd}`;
  const pattern = raw
    ? new RegExp(
        `(?<!${boundary})(?:${[literal, ...patterns.map((value) => String.raw`[+＋]?${value}`)].join("|")})(?!${boundary})`,
        "giu",
      )
    : null;
  return { masked, redact: (text) => (pattern ? text.replace(pattern, masked) : text) };
}

export function maskDeep<T>(v: T, redact = maskText): T {
  const seen = new WeakMap<object, unknown>();
  function visit(value: unknown): unknown {
    if (typeof value === "string") return redact(value);
    if (value === null || typeof value !== "object") return value;
    if (seen.has(value)) return seen.get(value);
    const copy: Record<string, unknown> | unknown[] = Array.isArray(value) ? new Array<unknown>(value.length) : {};
    seen.set(value, copy);
    for (const [key, child] of Object.entries(value)) {
      Object.defineProperty(copy, maskText(key), {
        value: visit(child),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return copy;
  }
  return visit(v) as T;
}
