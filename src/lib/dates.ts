import { fold, readNumber } from "./text";

export type When = {
  from?: string;
  to?: string;
  time?: string;
  quote: string;
  issue?: "past" | "invalid";
};

const DAY = 86_400_000;
const OFFSET = 7 * 3_600_000;
const pad = (n: number) => String(n).padStart(2, "0");
const dateText = (day: number) => new Date(day).toISOString().slice(0, 10);

/** A UTC midnight used only as a calendar coordinate, never as the current clock. */
function calendarDay(iso: string): number {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : new Date(Date.parse(iso) + OFFSET).toISOString().slice(0, 10);
  const [year, month, day] = date.split("-").map(Number);
  return Date.UTC(year, month - 1, day);
}

export function daysBetween(a: string, b: string): number {
  return (calendarDay(b) - calendarDay(a)) / DAY;
}

export function formatSlot(iso: string): string {
  const date = new Date(Date.parse(iso) + OFFSET);
  const weekday = date.getUTCDay();
  return `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} ${weekday === 0 ? "chủ nhật" : `thứ ${weekday + 1}`} ${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)}/${date.getUTCFullYear()}`;
}

// Only an exact accented spelling or its ASCII spelling is interchangeable.
// In particular, tôi/mái/thu must not turn into tối/mai/thứ through folding.
const vocabulary = new Map<string, string>();
for (const word of [
  "thứ",
  "chủ",
  "nhật",
  "tuần",
  "trước",
  "qua",
  "sau",
  "này",
  "cuối",
  "hôm",
  "nay",
  "ngày",
  "mai",
  "kia",
  "giờ",
  "phút",
  "kém",
  "rưỡi",
  "sáng",
  "chiều",
  "tối",
  "trưa",
  "đêm",
  "buổi",
  "lúc",
  "không",
  "một",
  "hai",
  "ba",
  "bốn",
  "tư",
  "năm",
  "sáu",
  "bảy",
  "tám",
  "chín",
  "mười",
  "mươi",
  "lăm",
  "của",
  "từ",
  "đến",
  "khoảng",
  "tháng",
  "mùng",
  "mồng",
  "người",
  "tiền",
  "cọc",
  "mét",
  "vuông",
  "con",
  "có",
  "tên",
  "chợ",
  "trường",
  "chị",
  "cô",
  "bác",
  "địa",
  "chỉ",
  "ở",
  "lựa",
  "chọn",
  "cái",
  "phương",
  "án",
  "lầu",
  "chạy",
  "suốt",
  "kéo",
  "dài",
  "hoạt",
  "động",
  "tự",
  "do",
  "ghé",
  "lịch",
  "đặt",
  "hẹn",
  "mục",
  "kết",
  "quả",
  "căn",
  "hộ",
  "phòng",
  "tầng",
  "quận",
  "hẻm",
  "ngõ",
  "đường",
  "ngách",
  "nhà",
  "số",
  "giá",
  "triệu",
  "nghìn",
  "ngàn",
  "tỷ",
  "củ",
]) {
  vocabulary.set(word, fold(word));
  vocabulary.set(fold(word), fold(word));
}

// Preserve distinctions whose accentless spellings collide. ASCII remains usable
// in the grammar positions where the intended meaning can be determined.
vocabulary.set("một", "one");
vocabulary.set("mốt", "aftertomorrow");
vocabulary.set("tới", "next");
vocabulary.set("tối", "evening");

type Source = { text: string; starts: number[]; ends: number[] };
function normalize(text: string): Source {
  const source: Source = { text: "", starts: [], ends: [] };
  for (const match of text.matchAll(/\p{L}[\p{L}\p{M}]*|\d+|[^\s]/gu)) {
    const word = match[0].normalize("NFC").toLowerCase();
    const value = vocabulary.get(word) ?? word;
    if (source.text) {
      source.text += " ";
      source.starts.push(match.index);
      source.ends.push(match.index);
    }
    source.text += value;
    for (let i = 0; i < value.length; i++) {
      source.starts.push(match.index);
      source.ends.push(match.index + match[0].length);
    }
  }
  return source;
}

type Found = { start: number; end: number; value: Omit<When, "quote">; period?: string };
const boundary = (pattern: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${pattern})(?![\\p{L}\\p{N}])`, "gdu");
const weekdayNumbers: Record<string, number> = { hai: 2, ba: 3, bon: 4, tu: 4, nam: 5, sau: 6, bay: 7 };
const number =
  "(?:\\d{1,2}|(?:muoi|hai muoi)(?: (?:mot|one|aftertomorrow|hai|ba|bon|tu|nam|lam|sau|bay|tam|chin))?|khong|mot|one|hai|ba|bon|tu|nam|sau|bay|tam|chin)";
const period = "(?:sang|chieu|toi|evening|trua|dem)";
const weekOffset = "(?:sau|next|toi|truoc)";
const unit = "(?:h|g|gio)";
const minuteUnit = "(?:phut|p)";
const countNoun = "(?:nguoi|thang|nam|phong|pn|tang|lau|con|toilet|met|m2|trieu|tr|cu|ty|nghin|ngan|k)";
const read = (s: string) => readNumber(s.replace(/\b(?:one|aftertomorrow)\b/g, "mot"));

// Every clock component has a name, so optional forms and range endpoints share
// exactly the same parsing and validation rules.
function clockPattern(id: string): string {
  return `(?<hour${id}>${number})(?:(?: (?<unit${id}>${unit}))(?:(?: (?<less${id}>kem) (?<minus${id}>${number})(?: ${minuteUnit})?)|(?: (?<minute${id}>\\d{1,2})(?: (?<minuteUnit${id}>${minuteUnit}))?)|(?: (?<half${id}>ruoi)))?| : (?<colon${id}>\\d{1,2})| (?<halfBare${id}>ruoi))?(?: (?:buoi )?(?<period${id}>${period}))?`;
}
type Clock = { hour: number; minute: number; minus: number; period?: string; explicit: boolean };
function clock(groups: Record<string, string>, id: string): Clock {
  return {
    hour: read(groups[`hour${id}`]),
    minute:
      groups[`half${id}`] || groups[`halfBare${id}`] ? 30 : Number(groups[`minute${id}`] ?? groups[`colon${id}`] ?? 0),
    minus: groups[`minus${id}`] ? read(groups[`minus${id}`]) : 0,
    period: groups[`period${id}`],
    explicit: Boolean(groups[`unit${id}`] || groups[`colon${id}`] || groups[`half${id}`] || groups[`halfBare${id}`]),
  };
}
function clockValue(clock: Clock, inheritedPeriod?: string): { time?: string; issue?: "invalid" } {
  const { minute } = clock;
  let { hour } = clock;
  const meridiem = clock.period ?? inheritedPeriod;
  if (!Number.isFinite(hour) || hour > 23 || minute > 59 || clock.minus > 59) return { issue: "invalid" };
  if (meridiem) {
    if (hour < 1 || hour > 12) return { issue: "invalid" };
    if (["chieu", "toi", "evening"].includes(meridiem)) hour = (hour % 12) + 12;
    else if (meridiem === "trua") hour = hour < 7 ? hour + 12 : hour;
    else if (meridiem === "dem") hour = hour === 12 ? 0 : hour < 6 ? hour : hour + 12;
    else hour %= 12;
  }
  const total = (hour * 60 + minute - clock.minus + 1440) % 1440;
  return { time: `${pad(Math.floor(total / 60))}:${pad(total % 60)}` };
}

/** Parse explicit temporal expressions; bare numbers are never dates or hours. */
export function parseWhen(text: string, now: string): When | null {
  const source = normalize(text);
  const s = source.text;
  const today = calendarDay(now);
  const year = new Date(today).getUTCFullYear();
  const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * DAY;
  const wholeExpression = (start: number, end: number) => {
    const before = text.slice(0, source.starts[start]);
    const after = text.slice(source.ends[end - 1]);
    return !/[\p{L}\p{M}\p{N}]$/u.test(before) && !/^[\p{L}\p{M}\p{N}]/u.test(after);
  };
  const dates: Found[] = [];
  const times: Found[] = [];
  const addDate = (match: RegExpExecArray, from: number, to = from, issue?: When["issue"], period?: string) => {
    if (!wholeExpression(match.index, match.index + match[0].length)) return;
    dates.push({
      start: match.index,
      end: match.index + match[0].length,
      period,
      value: {
        ...(issue === "invalid" ? {} : { from: dateText(from), to: dateText(to) }),
        ...(issue ? { issue } : from < today ? { issue: "past" as const } : {}),
      },
    });
  };
  const clauseBefore = (start: number) =>
    s
      .slice(0, start)
      .split(/[,;.!?]/)
      .at(-1) ?? "";
  const viewing = (prefix: string) => /(?:^| )(?:xem|qua|ghe|hen|dat lich)(?: |$)/.test(prefix);
  const nounBefore = (prefix: string, pattern: string) => new RegExp(`(?:^| )(?:${pattern}) $`).test(prefix);
  const blockedContext = (
    start: number,
    end: number,
    kind: "date" | "weekday" | "clock",
    bare = false,
    explicitDate = false,
  ) => {
    const prefix = clauseBefore(start);
    const suffix = s.slice(end);
    // These nouns own the following number even inside a viewing request.
    if (!explicitDate && nounBefore(prefix, "so|hem|ngo|duong|ngach|dia chi|o|quan|tang|lau|gia")) return true;
    if (kind === "weekday" && nounBefore(prefix, "(?:tin|lua chon|phuong an)(?: ho)?|cai|muc|ket qua")) return true;
    // "căn thứ N" is a reference even in a viewing request. A following
    // weekday is still parsed; "xem căn t7" keeps its existing date meaning.
    if (kind === "weekday" && s.startsWith("thu ", start) && nounBefore(prefix, "can(?: ho)?")) return true;
    if (!explicitDate && nounBefore(prefix, "can|phong|nha") && !viewing(prefix)) return true;
    if (
      kind === "date" &&
      /^ (?:trieu|tr|cu|ty|nghin|ngan|k|nguoi|thang|nam|tien|coc|met|vuong|m|m2|phong|pn|tang|con|h|g|gio)(?!\p{L})/u.test(
        suffix,
      )
    )
      return true;
    if (kind === "clock" && /^ (?:trieu|tr|cu|ty|nghin|ngan|k)(?!\p{L})/u.test(suffix)) return true;
    if (kind === "clock" && nounBefore(prefix, "chay|suot|trong|keo dai|hoat dong|tu do|thu|t")) return true;
    // A bare hour in an inventory continuation is still a count, e.g. a list
    // of rooms; an explicit clock unit or "lúc" resolves that ambiguity.
    if (bare && /(?:\d+|one|mot|hai|ba|bon) (?:toilet|phong|pn|tang|lau)[^;.!?]*, $/.test(s.slice(0, start)))
      return true;
    return false;
  };

  for (const match of s.matchAll(
    boundary("(?:ngay (?:mai|kia|aftertomorrow|mot)|hom (?:nay|sau|qua)|mai|aftertomorrow|mot)"),
  )) {
    const end = match.index + match[0].length;
    const prefix = clauseBefore(match.index);
    if (nounBefore(prefix, "ten|cho|truong|duong|chi|anh|co|bac|ong|ba|muoi")) continue;
    if (
      /^(?:mot|aftertomorrow)$/.test(match[0]) &&
      /^ (?:phong|can|tang|nguoi|thang|nam|con|trieu|gio|h|g)(?!\p{L})/u.test(s.slice(end))
    )
      continue;
    if (match[0] === "mot" && new RegExp(`^ (?:${period}|ruoi|kem)(?![\\p{L}\\p{N}])`, "u").test(s.slice(end)))
      continue;
    const offset =
      match[0] === "hom qua" ? -1 : match[0] === "hom nay" ? 0 : /(?:kia|aftertomorrow|mot)$/.test(match[0]) ? 2 : 1;
    addDate(match, today + offset * DAY);
  }
  for (const match of s.matchAll(boundary(`(${period}) nay`))) addDate(match, today, today, undefined, match[1]);

  const weekday = "(?:thu (?<weekday>2|3|4|5|6|7|hai|ba|bon|tu|nam|sau|bay)|t\\s*(?<short>[2-7])|chu nhat|cn)";
  const weekPattern = `(?:tuan (?<before>${weekOffset}|nay) )?${weekday}(?: (?:cua )?tuan (?<after>${weekOffset}|nay)| nay)?`;
  for (const match of s.matchAll(boundary(weekPattern))) {
    if (blockedContext(match.index, match.index + match[0].length, "weekday")) continue;
    const groups = match.groups!;
    const day = groups.weekday
      ? (weekdayNumbers[groups.weekday] ?? Number(groups.weekday)) - 2
      : groups.short
        ? Number(groups.short) - 2
        : 6;
    const week = groups.before ?? groups.after;
    let target = monday + (day + (week === "truoc" ? -7 : week && week !== "nay" ? 7 : 0)) * DAY;
    if (target < today && !week) target += 7 * DAY;
    addDate(match, target);
  }
  for (const match of s.matchAll(boundary(`cuoi tuan(?: (${weekOffset}|nay))?`))) {
    const saturday = monday + (match[1] === "truoc" ? -2 : match[1] && match[1] !== "nay" ? 12 : 5) * DAY;
    addDate(match, match[1] === "truoc" ? saturday : Math.max(today, saturday), saturday + DAY);
  }

  for (const match of s.matchAll(boundary("tuan truoc"))) {
    if (dates.some((date) => date.start <= match.index && date.end >= match.index + match[0].length)) continue;
    if (viewing(clauseBefore(match.index)) || s === match[0]) addDate(match, monday - 7 * DAY, monday - DAY);
  }

  const numericDate =
    "(?<marker>ngay )?(?<day>\\d{1,2}) (?<separator>[/\\-]) (?<month>\\d{1,2})(?: \\k<separator> (?<year>\\d{4}))?";
  const writtenDate =
    "(?<marker>(?:ngay|mung|mong) )?(?<day>\\d{1,2}) thang (?<month>\\d{1,2})(?: (?:nam )?(?<year>\\d{4}))?";
  for (const pattern of [numericDate, writtenDate]) {
    for (const match of s.matchAll(boundary(pattern))) {
      const end = match.index + match[0].length;
      const groups = match.groups!;
      const explicit = Boolean(groups.marker) || pattern === writtenDate;
      if (
        blockedContext(match.index, end, "date", false, explicit) ||
        // Reject fragments joined by date separators, not a separate preceding
        // number: it can be the minutes of a clock followed by this date.
        /[/-] $/.test(s.slice(0, match.index)) ||
        /^ [/-]/.test(s.slice(end))
      )
        continue;
      // Availability notation denotes a duration rather than an invalid date.
      if (!explicit && !groups.year && groups.day === "24" && ["7", "24"].includes(groups.month)) continue;
      const day = Number(groups.day);
      const month = Number(groups.month);
      let candidate = NaN;
      for (let y = groups.year ? Number(groups.year) : year; y <= (groups.year ? Number(groups.year) : year + 8); y++) {
        if (y < 100) break;
        const value = Date.UTC(y, month - 1, day);
        const check = new Date(value);
        if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) continue;
        candidate = value;
        if (groups.year || value >= today) break;
        const nextYear = Date.UTC(y + 1, month - 1, day);
        if (today - value <= nextYear - today) break;
      }
      addDate(match, candidate, candidate, Number.isFinite(candidate) ? undefined : "invalid");
    }
  }

  const precedingPeriod = (start: number): { period?: string; start: number } => {
    let prefix = s.slice(0, start);
    for (const date of dates) {
      if (date.end <= start)
        prefix =
          prefix.slice(0, date.start) + (date.period ?? "").padEnd(date.end - date.start, " ") + prefix.slice(date.end);
    }
    const match = prefix.match(new RegExp(`(?:^| )(${period})\\s+(?:(?:luc|tu|khoang) )?$`));
    return match ? { period: match[1], start: match.index! + (match[0].startsWith(" ") ? 1 : 0) } : { start };
  };
  const overlapsTime = (start: number, end: number) => times.some((time) => start < time.end && end > time.start);
  const addClock = (match: RegExpExecArray, range: boolean) => {
    const start = match.index;
    let end = start + match[0].length;
    const first = clock(match.groups!, "A");
    const minuteSpan = match.indices?.groups?.minuteA;
    if (
      !range &&
      minuteSpan &&
      !match.groups!.minuteUnitA &&
      !first.period &&
      source.starts[minuteSpan[0]] > source.ends[minuteSpan[0] - 2] &&
      new RegExp(`^ ${countNoun}(?![\\p{L}\\p{N}])`, "u").test(s.slice(minuteSpan[1]))
    ) {
      first.minute = 0;
      end = minuteSpan[0] - 1;
    }
    if (
      !wholeExpression(start, end) ||
      overlapsTime(start, end) ||
      dates.some((date) => start >= date.start && start < date.end)
    )
      return;
    const second = range ? clock(match.groups!, "B") : undefined;
    const previous = precedingPeriod(start);
    const inherited = first.period ?? second?.period ?? previous.period;
    if (!first.explicit && !second?.explicit && !inherited) return;
    if (blockedContext(start, end, "clock", !first.explicit) || /\d\s*[.,/\-–]\s*$/.test(s.slice(0, start))) return;
    const value = clockValue(first, inherited);
    if (second && clockValue(second, inherited).issue) value.issue = "invalid";
    times.push({ start: previous.start, end, value });
  };
  const rangePattern = `(?:(?:tu|khoang) )?${clockPattern("A")} (?:[-–]|den|next|toi) ${clockPattern("B")}`;
  for (const match of s.matchAll(boundary(rangePattern))) addClock(match, true);
  for (const match of s.matchAll(boundary(clockPattern("A")))) addClock(match, false);
  dates.sort((a, b) => a.start - b.start || b.end - a.end);
  times.sort((a, b) => a.start - b.start || b.end - a.end);
  let date = dates[0];
  const next = dates.find((candidate) => date && candidate.start >= date.end);
  if (date && next && /^ (?:den|next|toi) $/.test(s.slice(date.end, next.start))) {
    const first = date.value,
      last = next.value;
    const issue =
      first.issue === "invalid" || last.issue === "invalid" || !first.from || !last.to || first.from > last.to
        ? "invalid"
        : (first.issue ?? last.issue);
    date = {
      start: date.start,
      end: next.end,
      value: { from: first.from, to: last.to, ...(issue ? { issue } : {}) },
    };
  }
  const time = times[0];
  if (!date && !time) return null;
  const selected = [date, time].filter((item): item is Found => Boolean(item));
  const start = Math.min(...selected.map((item) => item.start));
  const end = Math.max(...selected.map((item) => item.end));
  const value = { ...date?.value, ...time?.value };
  if (date?.value.issue === "invalid" || time?.value.issue === "invalid") value.issue = "invalid";
  return { ...value, quote: text.slice(source.starts[start], source.ends[end - 1]) };
}
