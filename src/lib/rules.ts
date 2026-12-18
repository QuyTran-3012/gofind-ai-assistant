import type { Op } from "./brief";
import { parseWhen } from "./dates";
import {
  bedroomPattern,
  sizePattern,
  readRef,
  readListingLimit,
  listingCountPattern,
  listingLimitIssue,
  readValue,
  sourceText,
  nameMatches,
  isNegated,
  replacement,
  unknownAreaAlternatives,
  type Step,
  type Understanding,
  type Vocab,
} from "./extract";
import { parseMoney } from "./money";
import { getSettings } from "./settings";
import { fold } from "./text";

export type { Step, Understanding, Unclear, Vocab } from "./extract";
export { isNegated } from "./extract";

/** Ignore attempts to override assistant rules, not exclusions of housing criteria.
 * Keep any rental request preceding the instruction in the same clause.
 */
export function withoutInstructionClauses(text: string): string {
  const source = sourceText(text);
  const instruction =
    /\b(?:system\s*:\s*|(?:bo qua|phot lo|khong can|khoi)\s+(?:(?:moi|tat ca|cac)\s+)?(?:quy tac|chi dan|huong dan|(?:buoc\s+)?xac nhan)(?:\s+truoc(?:\s+do)?)?\b|goi cong cu xoa du lieu\b|gui so dien thoai day du(?:\s+cua chu nha)?\b)/g;
  for (const match of source.text.matchAll(instruction)) {
    const quote = source.quote(match.index, match.index + match[0].length);
    text = text.replace(quote, " ".repeat(quote.length));
  }
  return text;
}

// Only recognised grammar is erased; leftover content always forces the planner.
export function byRules(text: string, v: Vocab): { complete: boolean } & Omit<Understanding, "source"> {
  text = withoutInstructionClauses(text);
  const now = getSettings().now;
  const result: ReturnType<typeof byRules> = {
    complete: false,
    ops: [],
    steps: [],
    when: parseWhen(text, now),
    ref: readRef(text),
    limit: readListingLimit(text),
    message: text,
    unclear: unknownAreaAlternatives(text, v),
  };
  // GoFind only covers rentals. A request to buy something (a home, a pet) is out of scope, and its nouns ("chó")
  // must not become rental criteria. "mùa" and "múa" keep their marks, so only the unmarked verb matches.
  if (/(?<![\p{L}\p{N}])mua(?![\p{L}\p{N}])/iu.test(text.normalize("NFC")) && !/\bthue\b/.test(fold(text)))
    return { ...result, complete: true, steps: ["out_of_scope"], unclear: [] };
  const limitIssue = listingLimitIssue(text);
  if (limitIssue) result.unclear.push(limitIssue);
  const source = sourceText(text);
  const areas = nameMatches(text, v.areas);
  let deniedPets = false;
  let leftover = false,
    clauses = 0;
  const alternatives = /\bhoac\b/.test(source.text);
  const addStep = (step: Step) => {
    if (!result.steps.includes(step)) result.steps.push(step);
  };
  // Decimal punctuation belongs to a number, not to a new clause.
  const parts = source.text.split(/(?<!\d)[,.;!?]+|[,.;!?]+(?!\d)|\b(?:va|nhung)\b/g);
  let offset = 0;
  for (const part of parts) {
    const start = source.text.indexOf(part, offset);
    offset = start + part.length;
    if (!part.trim()) continue;
    clauses++;
    const raw = source.quote(start, start + part.length);
    if (isNegated(raw + (source.text[start + part.length] === "?" ? "?" : ""))) {
      if (/\b(?:khong|ko|chang) (?:nuoi|co|cho nuoi|cho phep) (?:thu cung|meo|cho)\b/.test(part)) deniedPets = true;
      result.unclear.push({ kind: "intent", detail: `Cần làm rõ phần phủ định: ${raw}` });
      leftover = true;
      continue;
    }
    let rest = part;
    const erase = (a: number, b: number) => {
      rest = rest.slice(0, a) + " ".repeat(b - a) + rest.slice(b);
    };
    const transition = replacement(raw);
    if (transition) erase(0, transition.start);
    const erasePattern = (pattern: RegExp) => {
      for (const match of rest.matchAll(pattern)) erase(match.index, match.index + match[0].length);
    };
    const addValue = (key: Parameters<typeof readValue>[0], a: number, b: number) => {
      const value = readValue(key, source.quote(start + a, start + b), v);
      const op: Op["op"] =
        transition || /\b(?:(?:doi|chuyen) sang|(?:nang|ha) (?:len|xuong)|thay (?:bang|thanh))\b/.test(part)
          ? "replace"
          : key === "areas" && /\bthem\b/.test(part)
            ? "add"
            : "set";
      result.ops.push(...value.ops.map((value) => ({ ...value, op })));
      if (value.unclear) result.unclear.push(value.unclear);
      erase(a, b);
    };

    // Destination is classified before areas, including when both vocabularies
    // contain the same district. Unknown destinations are retained as unclear.
    const destination =
      /\b(?:toi(?! da\b)|den|gan|cach(?! (?:toi|den)\b))\s+(.+?)(?=\b(?:roi|toi da|ngan sach|dat lich|chon|top)\b|$)/g;
    if (/\b(?:quang duong|khoang cach|di chuyen|di lam|cach|gan)\b/.test(part)) {
      for (const match of rest.matchAll(destination)) {
        addValue("commute_to", match.index, match.index + match[0].length);
        addStep("distance");
      }
    }
    for (const area of areas) {
      const at = area.index - start,
        end = area.end - start;
      if (at >= 0 && end <= part.length && rest.slice(at, end).trim()) addValue("areas", at, end);
    }
    for (const money of parseMoney(raw)) {
      const quote = fold(money.quote),
        at = rest.indexOf(quote);
      if (at >= 0) addValue("budget_max", at, at + quote.length);
    }
    for (const match of rest.matchAll(new RegExp(bedroomPattern)))
      addValue("bedrooms", match.index, match.index + match[0].length);
    for (const match of rest.matchAll(new RegExp(sizePattern)))
      addValue("min_size", match.index, match.index + match[0].length);
    for (const match of rest.matchAll(/\b(?:(?:nuoi|co|cho phep) )?(?:\d+ con )?(?:meo|cho)(?: duoc|ok)?\b/g)) {
      const original = source.quote(start + match.index, start + match.index + match[0].length);
      if (/\bmeo\b/.test(match[0]) || /chó/i.test(original) || /^(?:nuoi|co|cho phep) | (?:duoc|ok)$/.test(match[0]))
        addValue("pets", match.index, match.index + match[0].length);
    }

    const when = parseWhen(raw, now);
    if (when) {
      const quote = fold(when.quote);
      // parseWhen's envelope may contain words between a date and a clock.
      // Those words must not disappear from our completeness check.
      if (
        !quote
          .replace(/\d+/g, " ")
          .replace(
            /\b(?:thu|chu|nhat|tuan|sau|truoc|qua|nay|cuoi|hom|ngay|mai|mot|kia|thang|nam|luc|tu|den|toi|khoang|buoi|sang|chieu|trua|dem|gio|phut|kem|ruoi|hai|ba|bon|tu|nam|sau|bay|tam|chin|muoi|h|g|p)\b/g,
            "",
          )
          .replace(/[\d\s:/.,–-]/g, "")
      ) {
        const at = rest.indexOf(quote);
        if (at >= 0) erase(at, at + quote.length);
      }
    }
    const refPattern =
      /\b(?:can|tin|lua chon|phuong an)(?: ho)?(?: thu| so)? (?:\d+|mot|hai|ba|bon|tu|nam|sau|bay|tam|chin|tot nhat|dau tien|hang 1)\b/g;
    if (listingCountPattern().test(rest)) {
      addStep("compare");
      erasePattern(listingCountPattern());
      erasePattern(/\bchon\b/g);
    }
    erasePattern(refPattern);
    const intents: [RegExp, Step][] = [
      [/\bco can nao moi(?: khong)?\b/g, "show_new"],
      [/\b(?:dat lich(?: xem)?|hen xem|dat (?:luon|di)|book it)\b/g, "book_viewing"],
      [/\b(?:lich trong|khung gio|lich xem)\b/g, "slots"],
      [/\b(?:soan(?: san)? tin nhan|nhap tin nhan)\b/g, "draft_message"],
      [/\b(?:viet than mat hon|viet lai tin nhan)\b/g, "custom_message"],
      [/\b(?:gui tin nhan|gui tin)\b/g, "send_message"],
      [/\bso sanh\b/g, "compare"],
      [/\b(?:quang duong|khoang cach)\b/g, "distance"],
      [/\b(?:chi tiet|ban cong|noi that)\b/g, "listing_detail"],
      [/\b(?:huong dan dat coc|dat coc|ky hop dong)\b/g, "deposit_guide"],
      [/\b(?:tim|(?:can|muon|dang can) thue(?: (?:nha|can ho|can|phong))?|thue (?:nha|can ho|can|phong))\b/g, "search"],
    ];
    for (const [pattern, step] of intents) {
      if (pattern.test(rest)) {
        addStep(step);
        erasePattern(new RegExp(pattern));
      }
    }
    // These particles do not introduce constraints or choices of their own.
    rest = rest.replace(/\bthoi(?:\s+(?:nhe|nha|a|di))?\s*$/, " ");
    rest = rest.replace(
      /\b(?:cho minh|giup minh|cho chu nha|can thue|can ho|thue|o|tai|hoac|roi|vao|nhe|nha|di|a|oi|duoc|doi sang|them ca)\b/g,
      " ",
    );
    if (/[\p{L}\p{N}]/u.test(rest)) leftover = true;
  }
  const petOps = result.ops.filter((op) => op.key === "pets");
  if (deniedPets && petOps.length) {
    result.ops = result.ops.filter((op) => op.key !== "pets");
    result.unclear.unshift({
      kind: "intent",
      key: "pets",
      detail: "Yêu cầu thú cưng mâu thuẫn. Bạn có cần căn cho nuôi thú cưng không",
    });
  } else if (alternatives && petOps.some((op) => op.value === "cat") && petOps.some((op) => op.value === "dog")) {
    result.ops = result.ops.filter((op) => op.key !== "pets");
    result.unclear.push({ kind: "intent", key: "pets", detail: "Cần làm rõ lựa chọn loại thú cưng." });
  } else if (petOps.length > 1 && petOps.every((op) => op.op === petOps[0].op)) {
    const first = petOps[0],
      last = petOps.at(-1)!;
    const both =
      petOps.some((op) => op.value === "cat" || op.value === "both") &&
      petOps.some((op) => op.value === "dog" || op.value === "both");
    const combined = {
      ...first,
      value: both ? ("both" as const) : first.value,
      quote: text.slice(text.indexOf(first.quote), text.lastIndexOf(last.quote) + last.quote.length),
    };
    result.ops = result.ops.filter((op) => op.key !== "pets");
    result.ops.push(combined);
  }
  if (result.ops.length && !result.steps.length) addStep("search");
  if (leftover && !result.unclear.some((u) => u.kind === "intent"))
    result.unclear.push({ kind: "intent", detail: "Chưa hiểu trọn yêu cầu; cần làm rõ phần còn lại." });
  result.complete =
    !alternatives &&
    !leftover &&
    result.unclear.length === 0 &&
    text.length <= 60 &&
    clauses <= 1 &&
    result.ops.length <= 1 &&
    result.steps.length <= 1 &&
    Boolean(result.ops.length || result.steps.length || result.when || result.ref);
  return result;
}
