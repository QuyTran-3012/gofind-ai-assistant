import type { Key, Op } from "./brief";
import type { When } from "./dates";
import type { Place } from "./listings";
import { lessComparatives, parseMoney } from "./money";
import { fold, readNumber } from "./text";

export const steps = [
  "search",
  "compare",
  "distance",
  "slots",
  "draft_message",
  "custom_message",
  "book_viewing",
  "send_message",
  "listing_detail",
  "show_new",
  "deposit_guide",
  "out_of_scope",
] as const;
export const keys: Key[] = ["areas", "budget_max", "budget_min", "bedrooms", "pets", "commute_to", "min_size"];
export type Step = (typeof steps)[number];
export type Vocab = { areas: string[]; places: Place[] };
export type Unclear = {
  kind: "missing" | "reference" | "vague_value" | "intent" | "conflict";
  key?: Key;
  detail: string;
  unknownPlace?: string;
  unknownArea?: string;
  areaSuggestion?: string;
};
export type Understanding = {
  source: "rules" | "model" | "fallback";
  ops: Op[];
  steps: Step[];
  when: When | null;
  ref: number | null;
  unclear: Unclear[];
  limit?: number;
  rejectedQuotes?: boolean;
  message?: string;
};

/** Fold with offsets so every extracted quote still comes from the original. */
export function sourceText(raw: string): { text: string; quote(start: number, end: number): string } {
  let text = "";
  const starts: number[] = [],
    ends: number[] = [];
  for (const match of raw.matchAll(/\S+/gu)) {
    if (text) {
      text += " ";
      starts.push(match.index);
      ends.push(match.index);
    }
    for (const part of match[0].matchAll(/[^\p{M}]\p{M}*|\p{M}+/gu)) {
      const value = fold(part[0]);
      text += value;
      for (let i = 0; i < value.length; i++) {
        starts.push(match.index + part.index);
        ends.push(match.index + part.index + part[0].length);
      }
    }
  }
  return { text, quote: (start, end) => raw.slice(starts[start] ?? raw.length, ends[end - 1] ?? raw.length) };
}
export const escapePattern = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const wordPattern = (s: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${escapePattern(fold(s))}(?![\\p{L}\\p{N}])`, "gu");

/** Typed accents constrain a match; omitted accents remain wildcards. */
function compatibleName(typed: string, name: string): boolean {
  const letters = (text: string) =>
    text
      .toLowerCase()
      .normalize("NFD")
      .replace(/\s+/g, " ")
      .match(/[^\p{M}]\p{M}*/gu) ?? [];
  const input = letters(typed),
    expected = letters(name);
  return (
    input.length === expected.length &&
    input.every((char, index) => {
      const target = expected[index];
      if (fold(char) !== fold(target)) return false;
      if (char.startsWith("đ") && !target.startsWith("đ")) return false;
      return [...char.matchAll(/\p{M}/gu)].every((mark) => target.includes(mark[0]));
    })
  );
}

/** Resolve overlapping names once, using original evidence before length. */
export function nameMatches(
  text: string,
  names: string[],
): { index: number; end: number; name: string; quote: string }[] {
  const source = sourceText(text);
  const candidates = [...new Set(names)]
    .filter((name) => name.trim())
    .flatMap((name) =>
      [...source.text.matchAll(wordPattern(name))].flatMap((match) => {
        const quote = source.quote(match.index, match.index + match[0].length);
        return compatibleName(quote, name)
          ? [{ index: match.index, end: match.index + match[0].length, name, quote }]
          : [];
      }),
    );
  const exact = (match: (typeof candidates)[number]) =>
    Number(
      match.quote.normalize("NFC").toLowerCase().replace(/\s+/g, " ") ===
        match.name.normalize("NFC").toLowerCase().replace(/\s+/g, " "),
    );
  candidates.sort(
    (a, b) =>
      b.end - b.index - (a.end - a.index) || exact(b) - exact(a) || a.index - b.index || a.name.localeCompare(b.name),
  );
  const selected: typeof candidates = [];
  for (const candidate of candidates) {
    if (!selected.some((match) => candidate.index < match.end && match.index < candidate.end)) selected.push(candidate);
  }
  return selected.sort((a, b) => a.index - b.index);
}
export const numberPattern =
  "(?:\\d+(?:[.,]\\d+)?|(?:mot|hai|ba|bon|tu|nam|sau|bay|tam|chin|muoi)(?: (?:muoi|mot|hai|ba|bon|nam|sau|bay|tam|chin))*)";
export const bedroomPattern = new RegExp(
  `(?:(?:khong duoi|khong it hon|it nhat|toi thieu|toi da|nhieu nhat|duoi|it hon|tren|hon|dung|tu|tam|khoang) )?(${numberPattern})\\s*(?:phong(?: ngu)?|pn|ngu)(?: tro len)?\\b`,
  "gu",
);
export const sizePattern = new RegExp(
  `(?:(?:dien tich|it nhat|toi thieu|toi da|nhieu nhat|duoi|it hon|tu|tam|khoang) )*(${numberPattern})\\s*(?:m2|m²|met vuong)(?: tro len)?`,
  "gu",
);

/** Shared clause boundaries, with original text retained for evidence and accents. */
export function clausesOf(text: string): string[] {
  const source = sourceText(text);
  const clauses: string[] = [];
  let offset = 0;
  for (const part of source.text.split(/(?<!\d)[,.;!?]+|[,.;!?]+(?!\d)|\b(?:va|nhung)\b/g)) {
    const start = source.text.indexOf(part, offset);
    offset = start + part.length;
    if (part.trim()) clauses.push(source.quote(start, offset) + (source.text[offset] === "?" ? "?" : ""));
  }
  return clauses;
}

/** Only numeric comparators are exempt from the negation guard. */
function withoutBounds(text: string): string {
  const source = sourceText(text);
  const units = "(?:trieu|tr|cu|ty|ti|toi|nghin|ngan|k|dong|d|vnd|phong(?: ngu)?|pn|m2|m²|met vuong)(?![\\p{L}\\p{M}])";
  const less = lessComparatives.map(fold).join("|");
  const pattern = new RegExp(
    `\\b(?:khong (?:vuot )?qua|dung (?:vuot )?qua|(?:khong|ko) (?:qua|duoi|tren|${less})) (?=${numberPattern}\\s*(?:${units}|$|[,;!?]))`,
    "gu",
  );
  for (const match of source.text.matchAll(pattern))
    text = text.replace(source.quote(match.index, match.index + match[0].length), " ");
  return text;
}

export function isExcluded(text: string): boolean {
  const s = fold(text);
  // "X thì thôi/không" rejects X; bare "X thôi" restricts the choice to X.
  // "Thôi đổi/chuyển/thay/lấy/chọn ..." opens a new choice ("never mind, switch to ..."): not a rejection.
  // Check this before the question-ending không exemption in isNegated().
  return /\bthi\s+(?:thoi|bo|khoi|khong|ko)\b|\bthoi\s+(?:khoi|bo|khong|ko)\b|\b(?:bo qua|ngoai tru|tru)\b|\bngoai\s+.+\s+ra\b|\bloai\b.*\bra\b|\bthoi\s+(?!(?:nhe|nha|a|di|oi|duoc|doi|chuyen|thay|lay|chon)\b)\p{L}/u.test(
    s,
  );
}

/** Preserve đúng/đừng and bộ/bỏ distinctions; accept their ASCII spellings. */
export function isNegated(text: string): boolean {
  if (isExcluded(text)) return true;
  const remainder = withoutBounds(text);
  let words: string[] =
    remainder
      .normalize("NFC")
      .toLowerCase()
      .match(/[\p{L}\p{M}]+/gu) ?? [];
  if (["không", "khong"].includes(words.at(-1) ?? "")) {
    if (
      /\?\s*$/.test(remainder) ||
      words.slice(0, -1).some((word) => ["có", "co", "nào", "nao", "được", "duoc"].includes(word))
    )
      words = words.slice(0, -1);
  }
  return words.some((word) =>
    [
      "không",
      "khong",
      "ko",
      "đừng",
      "dừng",
      "dung",
      "ngừng",
      "ngung",
      "khỏi",
      "khoi",
      "bỏ",
      "bo",
      "chẳng",
      "chang",
      "chưa",
      "chua",
    ].includes(word),
  );
}

export function hasRemoval(text: string): boolean {
  const remainder = withoutBounds(text);
  const words =
    remainder
      .normalize("NFC")
      .toLowerCase()
      .match(/[\p{L}\p{M}]+/gu) ?? [];
  return (
    isExcluded(text) ||
    /\b(?:khong can|ko can)\b/.test(fold(remainder)) ||
    words.some((word) =>
      ["bỏ", "bo", "xóa", "xoa", "hủy", "huy", "khỏi", "khoi", "ngừng", "ngung", "đừng", "dừng", "dung"].includes(word),
    )
  );
}

/** A transition's source is evidence of the old value, never a new constraint. */
export function replacement(text: string): { target: string; start: number } | null {
  const source = sourceText(text);
  const verb = "(?:doi|thay|chuyen)";
  const connector = "(?:\\b(?:sang|qua|bang|thanh)\\b|=|->|→)";
  const before = new RegExp(`\\b${verb}(?: tu)?\\s+.+?\\s*${connector}\\s*`, "u");
  const after = new RegExp(`.+?\\s+\\b${verb}\\b\\s*${connector}\\s*`, "u");
  const match = before.exec(source.text) ?? after.exec(source.text);
  if (!match) return null;
  const start = match.index + match[0].length;
  return { target: source.quote(start, source.text.length), start };
}

export function wantsSearch(text: string): boolean {
  return clausesOf(text).some(
    (clause) =>
      !isNegated(clause) && /\b(?:tim|(?:can|muon|dang can) thue|thue (?:nha|can|phong))\b/.test(fold(clause)),
  );
}

export function wantsCompare(text: string): boolean {
  return clausesOf(text).some((clause) => !isNegated(clause) && /\bso sanh\b/.test(fold(clause)));
}

/** One insertion, deletion, substitution or adjacent transposition. */
function oneEditApart(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  if (a.length > b.length) return oneEditApart(b, a);
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length !== b.length) return a.slice(i) === b.slice(i + 1);
  return (
    a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2))
  );
}

export function unknownAreaAlternatives(text: string, v: Vocab): Unclear[] {
  const unclear: Unclear[] = [];
  for (const clause of clausesOf(text)) {
    const source = sourceText(clause);
    if (isNegated(clause)) continue;
    if (!nameMatches(clause, v.areas).length) {
      const match =
        /^(?:tim(?: (?:cho minh|giup minh))?(?: (?:nha|can(?: ho)?|phong)(?: thue)?)?|(?:can|muon) thue(?: nha)?) (?:o|tai|khu vuc) (.+)$/.exec(
          source.text,
        );
      if (match) {
        const areaText = match[1].split(/\b(?:gan|cach|toi da|ngan sach|dat lich|chon|top)\b/)[0].trim();
        const start = match[0].length - match[1].length;
        const label = source.quote(start, start + areaText.length).trim();
        if (!label) continue;
        const near = v.areas.filter((area) => oneEditApart(fold(label), fold(area)));
        unclear.push({
          kind: "missing",
          key: "areas",
          unknownArea: label,
          ...(near.length === 1 ? { areaSuggestion: near[0] } : {}),
          detail:
            near.length === 1
              ? "Chưa có dữ liệu khu vực “" + label + "”. Bạn muốn xác nhận khu vực " + near[0]
              : "Chưa có dữ liệu khu vực “" + label + "”. Bạn muốn tìm ở khu vực nào",
        });
      }
      continue;
    }
    if (!/\bhoac\b/.test(source.text)) continue;
    let offset = 0;
    for (const part of source.text.split(/\bhoac\b/g)) {
      const start = source.text.indexOf(part, offset);
      offset = start + part.length;
      const quote = source.quote(start, offset).trim();
      if (!part.trim() || nameMatches(quote, v.areas).length) continue;
      unclear.push({ kind: "intent", key: "areas", detail: `Chưa có dữ liệu hoặc chưa rõ khu vực: ${quote}` });
    }
  }
  return unclear;
}

export function readValue(key: Key, quote: string, v: Vocab): { ops: Omit<Op, "op">[]; unclear?: Unclear } {
  const s = fold(quote);
  const ops: Omit<Op, "op">[] = [];
  const add = (k: Key, value: Op["value"], inferred = false) => ops.push({ key: k, value, quote, inferred });
  const unknown = (detail: string): ReturnType<typeof readValue> => ({
    ops: [],
    unclear: { kind: "vague_value", key, detail },
  });
  if (key === "budget_max" || key === "budget_min") {
    const matches = parseMoney(quote);
    if (!matches.length) return unknown("Chưa đọc được số tiền (no_unit).");
    for (const match of matches) {
      const read = match.max ?? match.min;
      if (match.issue === "out_of_range" && read !== undefined && read > 0 && Number.isSafeInteger(read))
        return unknown(
          `Mình đọc được ${read.toLocaleString("vi-VN")} đ/tháng, nằm ngoài khoảng 1 đến 200 triệu đồng mỗi tháng nên chưa áp dụng.`,
        );
      if (match.issue)
        return unknown(
          {
            no_unit: "Số tiền chưa rõ đơn vị (no_unit); vui lòng nhập số tiền theo tháng.",
            out_of_range: "Ngân sách cần là mức dương từ 1 đến 200 triệu đồng mỗi tháng.",
            period: "Ngân sách đang tính theo kỳ khác; cần mức thuê mỗi tháng.",
            ambiguous_fraction: "Phần lẻ của số tiền chưa rõ; vui lòng ghi rõ đơn vị.",
          }[match.issue],
        );
      if (match.min !== undefined) add("budget_min", match.min, match.approx);
      if (match.max !== undefined) add("budget_max", match.max, match.approx);
    }
  } else if (key === "bedrooms") {
    const match = s.matchAll(new RegExp(bedroomPattern)).next().value;
    if (!match) return unknown("Chưa rõ số phòng ngủ.");
    if (/\b(?:toi da|nhieu nhat|duoi|it hon)\b/.test(s) && !/\bkhong (?:duoi|it hon)\b/.test(s))
      return unknown("Chưa hỗ trợ giới hạn trên cho số phòng ngủ.");
    const strict = /\b(?:tren|hon)\b/.test(match[0]) && !/\bkhong\b/.test(match[0]);
    const n = readNumber(match[1]) + (strict ? 1 : 0);
    if (!Number.isSafeInteger(n) || n < 0) return unknown("Số phòng ngủ không hợp lệ.");
    add(
      key,
      { op: strict || /\b(?:it nhat|toi thieu|tu|tro len|khong duoi|khong it hon)\b/.test(s) ? "gte" : "eq", n },
      /\b(?:tam|khoang)\b/.test(s),
    );
  } else if (key === "min_size") {
    const match = s.matchAll(new RegExp(sizePattern)).next().value;
    if (/\b(?:toi da|nhieu nhat|duoi|it hon)\b/.test(s) && !/\bkhong (?:duoi|it hon)\b/.test(s))
      return unknown("Chưa hỗ trợ giới hạn trên cho diện tích.");
    if (!match || !(readNumber(match[1]) > 0)) return unknown("Chưa rõ diện tích.");
    add(key, readNumber(match[1]), /\b(?:tam|khoang)\b/.test(s));
  } else if (key === "pets") {
    const words: string[] =
      quote
        .normalize("NFC")
        .toLowerCase()
        .match(/[\p{L}\p{M}]+/gu) ?? [];
    const cat = words.some((word) => word === "mèo" || word === "meo");
    // ASCII "cho" needs animal context: "co cho de xe" means parking space.
    const dog =
      words.some((word) => word === "chó") ||
      (words.includes("cho") &&
        /\b(?:nuoi|thu cung|con)\s+(?:\w+\s+)*cho\b/.test(s) &&
        !/\bcho (?:phep|de|do|ngoi|trong)\b/.test(s));
    if (!cat && !dog) return unknown("Chưa rõ loại thú cưng.");
    add(key, cat && dog ? "both" : cat ? "cat" : "dog");
  } else {
    const entries =
      key === "areas"
        ? v.areas.map((name) => ({ name, aliases: [name], id: null as string | null }))
        : v.places.map((place) => ({ name: place.name, aliases: [place.name, ...place.aliases], id: place.id }));
    const matches = nameMatches(
      quote,
      entries.flatMap((entry) => entry.aliases),
    );
    const found = entries.filter((entry) => matches.some((match) => entry.aliases.includes(match.name)));
    let rest = s;
    for (const match of matches)
      rest = rest.slice(0, match.index) + " ".repeat(match.end - match.index) + rest.slice(match.end);
    if (key === "areas") rest = rest.replace(/\bthoi(?:\s+(?:nhe|nha|a|di))?\s*[.!?]*\s*$/, " ");
    rest = rest
      .replace(
        /\b(?:o|tai|khu vuc|tim|thue|doi|sang|them|ca|hoac|va|toi|den|cach|quang duong|khoang cach|so sanh|gan|di chuyen|di lam)\b/g,
        " ",
      )
      .replace(/[^\p{L}\p{N}]/gu, "")
      .trim();
    if (!found.length || rest || (key === "commute_to" && found.length !== 1)) {
      if (key === "commute_to") {
        const source = sourceText(quote);
        const prefix = /^(?:(?:so sanh|quang duong|khoang cach|toi|den|cach|gan) )+/.exec(source.text)?.[0] ?? "";
        const label =
          source
            .quote(prefix.length, source.text.length)
            .replace(/[.!?]+$/, "")
            .trim() || quote;
        return {
          ops,
          unclear: { kind: "vague_value", key, detail: "Bạn muốn chọn địa điểm mốc nào", unknownPlace: label },
        };
      }
      return unknown(`Khu vực hoặc địa điểm chưa có trong dữ liệu hoặc chưa rõ: ${quote}`);
    }
    for (const entry of found) add(key, key === "areas" ? [entry.name] : { place_id: entry.id, label: entry.name });
  }
  return { ops };
}

export const defaultListingLimit = 3;
const countNumber =
  "(?:[-−+]?\\d+(?:[.,]\\d+)?|(?:khong|mot|hai|ba|bon|tu|nam|sau|bay|tam|chin|muoi)(?: (?:tram|nghin|ngan|muoi|linh|le|mot|hai|ba|bon|tu|nam|sau|bay|tam|chin))*)";
export const listingCountPattern = () =>
  new RegExp(
    "(?<![\\p{L}\\p{N}])(?:top(?: |-)(" +
      countNumber +
      ")(?: can(?: ho)?)?|(" +
      countNumber +
      ") can(?: ho)?(?: tot nhat| thoi)?)(?![\\p{L}\\p{N}])",
    "gu",
  );

function rawListingLimit(text: string): number | undefined {
  const source = sourceText(text);
  const count = [...source.text.matchAll(listingCountPattern())]
    .filter((match) => {
      const quote = source.quote(match.index, match.index + match[0].length);
      return (
        !/\bcần\b/iu.test(quote.normalize("NFC")) &&
        !(
          match[2] === "khong" &&
          /^\s*(?:dung|them|thue|tim|phong)\b/.test(source.text.slice(match.index + match[0].length))
        )
      );
    })
    .at(-1);
  if (!count) return undefined;
  const value = count[1] ?? count[2];
  if (/\b(?:nghin|ngan)\b/.test(value)) return 1000;
  return /^[-−]/.test(value) ? -Number(value.slice(1)) : readNumber(value.replace(/^\+/, ""));
}

export function readListingLimit(text: string): number | undefined {
  const count = rawListingLimit(text);
  if (count === undefined) return undefined;
  return Number.isInteger(count) ? Math.min(10, Math.max(1, count)) : defaultListingLimit;
}

export function listingLimitIssue(text: string): Unclear | undefined {
  const count = rawListingLimit(text);
  const limit = readListingLimit(text);
  if (count !== undefined && count !== limit)
    return { kind: "intent", detail: "Số lượng căn ngoài giới hạn 1–10; đang dùng tối đa " + limit + " căn." };
}

export function readRef(text: string): number | null {
  const s = fold(text).replace(listingCountPattern(), " ");
  const refs = new Set<number>();
  const pattern = new RegExp(
    `\\b(?:can|tin|lua chon|phuong an)(?: ho)?(?: thu| so)? (${numberPattern})(?![\\p{L}\\p{N}])`,
    "gu",
  );
  for (const match of s.matchAll(pattern)) {
    if (
      !/\b(?:thu|so)\b/.test(match[0]) &&
      /^\s*(?:phong|pn|tang|m2|met|trieu|con)\b/.test(s.slice(match.index + match[0].length))
    )
      continue;
    const n = readNumber(match[1]);
    if (Number.isSafeInteger(n) && n > 0) refs.add(n);
  }
  if (/\bcan (?:tot nhat|dau tien|hang (?:1|mot))\b/.test(s)) refs.add(1);
  return refs.size === 1 ? [...refs][0] : null;
}
