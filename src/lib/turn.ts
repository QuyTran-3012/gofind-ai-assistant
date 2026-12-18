import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { applyOps, effectiveBudget, loadBrief, saveBrief, type Brief, type Key, type Op, type Values } from "./brief";
import * as confirm from "./confirm";
import type { Card, Commit, Deny } from "./confirm";
import { db, tx } from "./db";
import { formatSlot } from "./dates";
import { closePlan, replanInactive, reopenSlots, resumePlan, runPlan, startPlan } from "./execute";
import { defaultListingLimit, type Step, type Understanding, type Unclear } from "./extract";
import {
  addKnown,
  findPlace,
  getKnown,
  getLastShown,
  getListing,
  listActive,
  listPlaces,
  listingPhoneRedactor,
  setLastShown,
} from "./listings";
import { callModel } from "./llm";
import { buildPlan, mergeRequest, newBudget, type Plan } from "./plan";
import { loadPlan, renderDraft, safeContactName, replaceConfirmation, savePlan, type PlanState } from "./plan-state";
import { understand } from "./planner";
import { byRules } from "./rules";
import { distancesKm, rank, rankByPrice, relaxations, search } from "./rank";
import { pickQuestion, type Choice, type Reply } from "./reply";
import { assertEpoch, rt, withTurnLock } from "./runtime";
import { getSettings, userId } from "./settings";
import { fold } from "./text";
import { safeText } from "./usage-log";
export type { Choice, Reply, ReplyCard } from "./reply";

type Loaded = { plan: Plan; state: PlanState };
// Keep issued tokens only in RAM, so an informational reply never revokes a card.
const issued = new Map<string, { epoch: number; card: Card }>();
let issuedEpoch = -1;
export function clearTurnCache(): void {
  issued.clear();
  issuedEpoch = -1;
}
function prepareEpoch(epoch: number): void {
  if (issuedEpoch !== epoch) {
    issued.clear();
    issuedEpoch = epoch;
  }
}
function cardFor(id: string, epoch: number): Card | null {
  const cached = issued.get(id);
  const row = db().prepare("SELECT token_hash FROM confirmations WHERE id = ? AND status = 'pending'").get(id) as
    { token_hash: string } | undefined;
  if (cached?.epoch === epoch && row?.token_hash === createHash("sha256").update(cached.card.token).digest("hex"))
    return cached.card;
  assertEpoch(epoch);
  const card = confirm.reissue(id);
  if ("deny" in card) return null;
  issued.set(id, { epoch, card });
  return card;
}
const empty = (): Reply => ({
  text: "",
  cards: [],
  assumptions: [],
  draft: null,
  question: null,
  quick: [],
  confirmation: null,
  mode: rt().model ? "rules" : "mock",
});
const context = (turn: number) => {
  const s = getSettings();
  return { now: s.now, session: s.sessionId, turn, kind: "chat" as const };
};
function latest(waitingOnly = false): Loaded | null {
  const s = getSettings();
  const rows = db()
    .prepare("SELECT id FROM plans WHERE session_id = ? AND user_id = ? ORDER BY rowid DESC")
    .all(s.sessionId, userId(s)) as { id: string }[];
  for (const row of rows) {
    const loaded = loadPlan(row.id);
    if (loaded && (!waitingOnly || loaded.state.waiting)) return loaded;
  }
  return null;
}
/** The newest draft of this session, which a sentence such as "gửi tin nhắn nháp đó" refers to. */
function latestDraft(): { listing_id: string; draft: string } | null {
  const s = getSettings();
  const rows = db()
    .prepare("SELECT id FROM plans WHERE session_id = ? AND user_id = ? ORDER BY rowid DESC")
    .all(s.sessionId, userId(s)) as { id: string }[];
  for (const row of rows) {
    const loaded = loadPlan(row.id);
    const draft = loaded && output<{ listing_id: string; draft: string }>(loaded, "message.renderTemplate");
    if (draft) return draft;
  }
  return null;
}
/** A request paused by a criteria conflict: its steps and date run once the user picks a value. */
type Held = Pick<Understanding, "steps" | "when" | "limit">;
function heldKey(): string {
  const s = getSettings();
  return `held:${s.sessionId}:${userId(s)}`;
}
function hold(request: Held | null): void {
  if (request)
    db()
      .prepare("INSERT INTO kv (key, json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json")
      .run(heldKey(), JSON.stringify(request));
  else db().prepare("DELETE FROM kv WHERE key = ?").run(heldKey());
}
function held(): Held | null {
  const row = db().prepare("SELECT json FROM kv WHERE key = ?").get(heldKey()) as { json: string } | undefined;
  return row ? (JSON.parse(row.json) as Held) : null;
}
function output<T>(l: Loaded, tool: string): T | null {
  const step = l.plan.subtasks.find((t) => t.allowed_tools.includes(tool));
  return step ? ((l.state.steps[step.id]?.output as T) ?? null) : null;
}
function bookingDone(l: Loaded): boolean {
  return l.plan.subtasks.some(
    (t) => t.output_schema.required?.includes("booking_id") && l.state.steps[t.id].status === "done",
  );
}
function saveMessage(role: string, value: unknown, turn: number, epoch: number): void {
  assertEpoch(epoch);
  // Confirmation tokens are returned once to the caller, never kept in chat history.
  const json = JSON.stringify(value, (key, value: unknown) =>
    key === "token" ? undefined : typeof value === "string" ? safeText(value) : value,
  );
  db()
    .prepare("INSERT INTO messages(id, session_id, turn, role, json) VALUES (?, ?, ?, ?, ?)")
    .run(randomUUID(), getSettings().sessionId, turn, role, json);
}
function finish(r: Reply, turn: number, epoch: number): Reply {
  const clean = JSON.parse(
    JSON.stringify(r, (_key, value: unknown) => (typeof value === "string" ? safeText(value) : value)),
  ) as Reply;
  if (clean.question) clean.question = clean.question.replace(/[?？]/g, "").replace(/[.!…\s]+$/u, "") + "?";
  tx(() => {
    saveMessage("assistant", clean, turn, epoch);
    if (clean.cards.length)
      addKnown(
        userId(getSettings()),
        clean.cards.map((card) => card.listing_id),
      );
  });
  return clean;
}
function nextTurn(): number {
  return (db().prepare("SELECT COALESCE(MAX(turn), 0) + 1 AS n FROM messages").get() as { n: number }).n;
}
function offered(choice: Choice): boolean {
  const rows = db()
    .prepare("SELECT json FROM messages WHERE session_id = ? AND role = 'assistant' ORDER BY rowid DESC")
    .all(getSettings().sessionId) as { json: string }[];
  return rows.some((row) => (JSON.parse(row.json) as Reply).quick?.some((q) => isDeepStrictEqual(q.choice, choice)));
}
/** The latest reply whose draft is exactly this message, so that pasting it back does not start a new search. */
function draftEcho(text: string): Reply | undefined {
  const flat = (value: string) => value.replace(/\s+/g, " ").trim();
  const rows = db()
    .prepare("SELECT json FROM messages WHERE session_id = ? AND role = 'assistant' ORDER BY rowid DESC")
    .all(getSettings().sessionId) as { json: string }[];
  return rows.map((row) => JSON.parse(row.json) as Reply).find((r) => r.draft && flat(r.draft) === flat(text));
}
function confirmationRow(id: string) {
  const s = getSettings();
  return db()
    .prepare(
      "SELECT id, params_json, plan_id, status FROM confirmations WHERE id = ? AND session_id = ? AND user_id = ?",
    )
    .get(id, s.sessionId, userId(s)) as
    { id: string; params_json: string; plan_id: string | null; status: string } | undefined;
}
function pickButtons(ids: string[], step: Step): Reply["quick"] {
  return ids.flatMap((id) => {
    const l = getListing(id);
    return l?.status === "active" ? [{ label: l.title, choice: { type: "pick" as const, listing_id: id, step } }] : [];
  });
}
const criterionLabels: Record<Key, string> = {
  areas: "Khu vực",
  budget_max: "Ngân sách tối đa",
  budget_min: "Ngân sách tối thiểu",
  bedrooms: "Phòng ngủ",
  pets: "Thú cưng",
  commute_to: "Nơi đi làm",
  min_size: "Diện tích tối thiểu",
};
function valueText(value: unknown, key?: Key): string {
  if (value === null || value === undefined) return "không ràng buộc";
  if (typeof value === "number")
    return key === "bedrooms"
      ? `${value} phòng ngủ`
      : key === "min_size"
        ? `${value.toLocaleString("vi-VN")} m²`
        : `${value.toLocaleString("vi-VN")} đ`;
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "object") {
    const v = value as { label?: string; op?: string; n?: number };
    if (typeof v.label === "string") return v.label;
    if (typeof v.n === "number") return `${v.op === "gte" ? "từ " : "đúng "}${v.n} phòng ngủ`;
    return "tiêu chí đang chờ làm rõ";
  }
  if (key === "pets") return { cat: "mèo", dog: "chó", both: "mèo và chó" }[String(value)] ?? String(value);
  return String(value);
}
function briefQuick(key: Key, value: unknown, label = valueText(value, key)): Reply["quick"][number] {
  return {
    label,
    choice: {
      type: "brief",
      ops: [{ op: value === null ? "clear" : "replace", key, ...(value === null ? {} : { value }) }],
    },
  };
}

/** Project stored execution results without sending any listing content to a model. */
function replyFor(
  epoch: number,
  l: Loaded | null,
  b: Brief,
  options: { searched?: boolean; known?: Set<string>; showNew?: boolean; unclear?: Unclear[]; limit?: number } = {},
): Reply {
  const r = empty(),
    s = getSettings(),
    id = userId(s);
  const searchStep = l?.plan.subtasks.find((step) => step.allowed_tools.includes("listings.search"));
  if (searchStep && l!.state.steps[searchStep.id].status === "failed") {
    r.text = searchStep.on_failure.fallback + ".";
    return r;
  }
  const ls = listActive(),
    found = search(ls, b);
  const unknownPlaces = options.unclear?.filter((issue) => issue.unknownPlace) ?? [];
  const place =
    !unknownPlaces.length && b.commute_to.value ? findPlace(b.commute_to.value as Values["commute_to"]) : null;
  const distanceOutput = l && output<{ distances_km: Record<string, number> }>(l, "geo.distance");
  const dist = distanceOutput ? distanceOutput.distances_km : place ? distancesKm(found.matches, place) : null;
  const visible = options.showNew ? found.matches.filter((x) => !options.known?.has(x.id)) : found.matches;
  const limit = l?.state.request.limit ?? options.limit ?? defaultListingLimit;
  const ranking = l && !options.showNew ? output<{ ranked: ReturnType<typeof rank> }>(l, "rank.score") : null;
  const visibleById = new Map(visible.map((listing) => [listing.id, listing]));
  const ranked =
    ranking && ranking.ranked.every((item) => visibleById.has(item.id))
      ? ranking.ranked
      : rank(visible, b, dist, s.now, limit);
  r.cards = ranked.map((item, i) => {
    const listing = visibleById.get(item.id)!;
    return {
      listing_id: item.id,
      rank: i + 1,
      title: listing.title,
      price_vnd: listing.price_vnd,
      km: dist?.[item.id] ?? null,
      stale_price: item.stale_price,
      merged_ids: found.merged[item.id] ?? [],
      reasons: item.reasons,
    };
  });
  r.text = options.showNew
    ? `Có ${visible.length} căn mới khớp nhu cầu đã lưu.`
    : `Có ${found.matches.length} căn khớp nhu cầu.`;
  if (
    ranked.length &&
    l?.state.request.steps.includes("compare") &&
    !ranked[0].reasons.includes("Xếp theo giá tăng dần")
  )
    r.text += ` Đã chọn ${ranked.length} căn để so sánh, căn xếp đầu là "${r.cards[0].title}".`;
  if (options.searched) {
    assertEpoch(epoch);
    setLastShown(
      id,
      s.sessionId,
      r.cards.map((c) => c.listing_id),
    );
  }
  for (const criterion of Object.values(b)) {
    if (criterion.status === "stale")
      r.assumptions.push({
        key: criterion.key,
        text: `Đang dùng thông tin cũ: ${valueText(criterion.value, criterion.key)}, ghi nhận ngày ${criterion.confirmed_at?.slice(0, 10)}.`,
      });
    if (criterion.status === "inferred")
      r.assumptions.push({ key: criterion.key, text: `Tạm hiểu ${valueText(criterion.value, criterion.key)}.` });
  }
  const missingPlace = (label: string) => ({
    key: "commute_to" as const,
    text: `Chưa có dữ liệu địa điểm “${label}”. Chưa tính quãng đường đến mốc này.`,
  });
  for (const issue of unknownPlaces) r.assumptions.push(missingPlace(issue.unknownPlace!));
  if (!unknownPlaces.length && !place && b.commute_to.value)
    r.assumptions.push(missingPlace((b.commute_to.value as Values["commute_to"]).label));
  const us = (options.unclear ?? []).filter((issue) => {
    if (!issue.detail.startsWith("Số lượng căn")) return true;
    r.assumptions.push({ text: issue.detail });
    return false;
  });
  for (const key of ["areas", "budget_max"] as const)
    if (b[key].status === "missing")
      us.push({
        kind: "missing",
        key,
        detail: key === "areas" ? "Bạn muốn tìm ở khu vực nào" : "Ngân sách tối đa mỗi tháng là bao nhiêu",
      });
  const min = b.budget_min.value;
  const max = effectiveBudget(b);
  const invalidRange = typeof min === "number" && max !== null && min > max;
  for (const c of Object.values(b))
    if (c.conflict)
      us.push({
        kind: "conflict",
        key: c.key,
        detail:
          invalidRange && c.key === "budget_min"
            ? "Ngân sách tối đa " +
              valueText(max) +
              " thấp hơn tối thiểu " +
              valueText(min) +
              ". Bạn muốn chỉnh cận nào"
            : `Bạn chọn ${valueText(c.value, c.key)} đã lưu hay ${valueText(c.conflict.value, c.key)} vừa nêu`,
      });
  const q = pickQuestion(us);
  const deferred = (u: Unclear): Reply["assumptions"][number] => ({
    text: u.unknownArea
      ? "Chưa có dữ liệu khu vực “" +
        u.unknownArea +
        "”." +
        (u.areaSuggestion ? " Có thể bạn muốn tìm ở " + u.areaSuggestion + "." : "")
      : u.key === "pets" && u.detail.includes("mâu thuẫn")
        ? "Yêu cầu thú cưng mâu thuẫn; chưa áp dụng tiêu chí trong lượt này."
        : u.kind === "vague_value" && (u.key === "budget_max" || u.key === "budget_min")
          ? u.detail
          : u.kind === "missing"
            ? `Chưa có tiêu chí ${u.key ? criterionLabels[u.key].toLowerCase() : "cần thiết"}; kết quả dùng phần nhu cầu hiện có.`
            : u.kind === "conflict" && u.key
              ? `Đang giữ ${valueText(b[u.key].value, u.key)}; đề xuất ${valueText(b[u.key].conflict?.value, u.key)} còn chờ làm rõ.`
              : u.kind === "reference"
                ? "Chưa xác định chắc căn được nhắc tới."
                : u.kind === "vague_value"
                  ? "Một giá trị trong yêu cầu chưa rõ; chưa áp dụng giá trị đó."
                  : "Một phần yêu cầu chưa rõ; đang xử lý phần đã hiểu.",
    ...(u.key ? { key: u.key } : {}),
  });
  for (const other of us) {
    if (other === q || other.unknownPlace) continue;
    // Several unclear parts of one kind share a sentence; show it once.
    const note = deferred(other);
    if (!r.assumptions.some((a) => a.text === note.text)) r.assumptions.push(note);
  }
  if (q) {
    r.question = q.detail;
    if (q.unknownPlace) {
      r.quick = listPlaces().map((place) =>
        briefQuick("commute_to", { place_id: place.id, label: place.name }, place.name),
      );
    } else if (q.areaSuggestion) {
      r.quick = [briefQuick("areas", [q.areaSuggestion], q.areaSuggestion)];
    } else if (q.kind === "conflict" && q.key === "budget_min" && invalidRange) {
      r.quick = [
        briefQuick("budget_max", min, "Nâng mức tối đa lên " + valueText(min)),
        briefQuick("budget_min", max, "Hạ mức tối thiểu xuống " + valueText(max)),
      ];
    } else if (q.kind === "conflict" && q.key) {
      const c = b[q.key];
      r.quick = [briefQuick(q.key, c.value), briefQuick(q.key, c.conflict!.value)];
      if (q.key === "budget_max") {
        const high = Math.max(c.value as number, c.conflict!.value as number);
        const alternative = structuredClone(b);
        alternative.budget_max.value = high;
        alternative.budget_max.conflict = null;
        const extra = search(ls, alternative).matches.length - found.matches.length;
        r.text += ` Đang tìm theo mức thấp hơn; nâng lên ${valueText(high)} thì có thêm ${extra} căn.`;
      }
    } else if (q.kind === "missing" && q.key === "areas") {
      const counts = new Map<string, number>();
      for (const x of found.matches) counts.set(x.area, (counts.get(x.area) ?? 0) + 1);
      if (q.unknownArea && !counts.size)
        for (const listing of ls) counts.set(listing.area, (counts.get(listing.area) ?? 0) + 1);
      r.quick = [...counts]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([area]) => briefQuick("areas", [area], area));
    } else if (q.kind === "missing" && q.key === "budget_max") {
      r.quick = [...new Set(found.matches.map((x) => x.price_vnd))]
        .sort((a, b) => a - b)
        .slice(0, 3)
        .map((n) => briefQuick("budget_max", n));
    } else if (q.kind === "reference") r.quick = pickButtons(getLastShown(id)?.ids ?? [], "book_viewing");
    else
      r.quick = pickButtons(
        r.cards.map((c) => c.listing_id),
        "listing_detail",
      );
  }
  if (b.areas.status === "missing" || b.budget_max.status === "missing")
    r.text += " Đây là kết quả tạm theo thông tin hiện có.";
  if (!found.matches.length && !q?.unknownPlace && !q?.unknownArea && !invalidRange && q?.key !== "pets") {
    const suggestions = relaxations(ls, b);
    if (!q || q.kind === "intent") r.question = "Bạn muốn nới tiêu chí nào";
    r.quick.push(
      ...suggestions.map((x) =>
        briefQuick(x.key, x.value, `${criterionLabels[x.key]}: ${valueText(x.value, x.key)} (${x.count} căn)`),
      ),
    );
  }
  if (l) {
    refreshComposedDraft(l, b, epoch);
    const draft = output<{ listing_id: string; draft: string }>(l, "message.renderTemplate");
    r.draft = draft?.draft ?? null;
    const when = l.state.request.when;
    if (when?.from) {
      const dayLabel = (date: string) =>
        formatSlot(date + "T00:00:00+07:00")
          .split(" ")
          .slice(1)
          .join(" ");
      r.assumptions.push({
        text:
          "Ngày xem: " +
          dayLabel(when.from) +
          (when.to && when.to !== when.from ? " đến " + dayLabel(when.to) : "") +
          ".",
      });
    }
    if (l.plan.subtasks.some((t) => t.allowed_tools.includes("listings.getSlots")) && (!when?.from || when.issue))
      r.assumptions.push({ text: "Tạm tìm lịch trong 7 ngày kể từ hôm nay." });
    for (const step of Object.values(l.state.steps))
      if (step.note && step.note !== "fallback") r.assumptions.push({ text: step.note });
    if (l.state.steps.S0?.note === "fallback" && rt().model)
      r.assumptions.push({ text: "Model chưa hiểu trọn câu; đang dùng phần đã hiểu bằng luật code." });
    const waiting = l.state.waiting;
    if (waiting?.input === "slot") {
      if (q && !q.unknownPlace) r.assumptions.push(deferred(q));
      if (
        when?.from &&
        waiting.options.some((o) => o.slot.slice(0, 10) < when.from! || o.slot.slice(0, 10) > (when.to ?? when.from!))
      ) {
        const date = (day: string) => formatSlot(`${day}T00:00:00+07:00`).split(" ").at(-1);
        const range = date(when.from) + (when.to && when.to !== when.from ? ` đến ${date(when.to)}` : "");
        r.text += ` Một số lựa chọn ở ngày khác, ngoài ngày yêu cầu ${range}; hãy kiểm tra ngày trên từng nút giờ.`;
      }
      r.question =
        when?.issue === "past"
          ? "Ngày yêu cầu đã qua, bạn chọn khung giờ xem ngày khác nào"
          : "Bạn chọn khung giờ xem nào";
      r.quick = waiting.options.map((o) => ({
        label: `${getListing(o.listing_id)?.title}: ${formatSlot(o.slot)}`,
        choice: { type: "slot", plan_id: l.plan.plan_id, ...o },
      }));
    } else if (waiting?.input === "confirmation") {
      const row = confirmationRow(waiting.confirmation_id);
      if (row?.status === "pending") {
        r.confirmation = cardFor(row.id, epoch);
      }
      if (!r.confirmation && row) {
        r.text += " Thẻ đã hết hiệu lực; bạn có thể tạo lại theo tham số cũ.";
        r.quick.push({ label: "Tạo lại thẻ", choice: { type: "recreate", confirmation_id: row.id } });
      }
    }
    if (r.draft) r.quick.push({ label: "Gửi nháp", choice: { type: "send_draft", plan_id: l.plan.plan_id } });
  }
  return r;
}

/** Fill model placeholders from the authoritative selection after every resume. */
function refreshComposedDraft(l: Loaded, b: Brief, epoch: number): void {
  const composed = [...l.plan.subtasks]
    .reverse()
    .find(
      (t) =>
        t.agent === "planner" &&
        !t.allowed_tools.length &&
        typeof (l.state.steps[t.id]?.output as { template?: unknown } | null)?.template === "string",
    );
  const draftStep = l.plan.subtasks.find((t) => t.allowed_tools.includes("message.renderTemplate"));
  if (!composed || !draftStep) return;
  const old = l.state.steps[draftStep.id].output as { listing_id: string; draft: string } | null;
  const home = old ? getListing(old.listing_id) : null;
  if (!old || !home) return;
  const booking = l.plan.subtasks.find((t) => t.needs_confirmation && t.output_schema.required?.includes("booking_id"));
  const booked = booking && l.state.steps[booking.id].status === "done";
  const proposal = booking ? (l.state.steps[booking.depends_on[0]].output as { params?: Commit } | null) : null;
  const current = l.state.waiting?.input === "confirmation" ? confirmationRow(l.state.waiting.confirmation_id) : null;
  const params = current ? (JSON.parse(current.params_json) as Commit) : null;
  const slot =
    params?.action === "book_viewing"
      ? params.slot
      : booked && proposal?.params?.action === "book_viewing"
        ? proposal.params.slot
        : null;
  const template = (l.state.steps[composed.id].output as { template: string }).template;
  const rendered =
    params?.action === "send_message" && !slot
      ? renderDraft(home, b, null, true)
      : safeText(
          template
            .replace("{{ten_chu}}", () => safeContactName(home.contact.name))
            .replace("{{tin_dang}}", () => home.title)
            .replace("{{thoi_gian}}", () => (slot ? formatSlot(slot) : "(chọn giờ)")),
        );
  if (params?.action === "send_message" && params.body !== rendered && current?.status === "pending") {
    const card = cardFor(current.id, epoch);
    if (card) {
      assertEpoch(epoch);
      const updated = confirm.edit(current.id, card.token, { ...params, body: rendered });
      if (!("deny" in updated)) {
        issued.set(updated.id, { epoch, card: updated });
        Object.assign(l, loadPlan(l.plan.plan_id)!);
      }
    }
  } else if (old.draft !== rendered) {
    l.state.steps[draftStep.id].output = { listing_id: home.id, draft: rendered };
    assertEpoch(epoch);
    savePlan(l.plan, l.state, 0);
  }
}

async function begin(
  u: Understanding,
  planId: string,
  turn: number,
  epoch: number,
  previous: Loaded | null = null,
  listingId: string | null = null,
): Promise<Loaded> {
  let replans = 0;
  if (previous) {
    u = mergeRequest(previous.state.request, u);
    replans = previous.state.replans + 1;
    closePlan(previous.plan.plan_id, epoch);
  }
  // Ops are applied once by the executor; mergeRequest carries only intent and date.
  const s = getSettings();
  const p = buildPlan(u, { planId, taskId: s.taskId, now: s.now, listingId });
  const state = startPlan(p, u, { turn, ms: 0 }, epoch, replans);
  await runPlan(p, state, epoch);
  return loadPlan(planId)!;
}
function denyText(deny: Deny): string {
  return deny === "slot_unavailable"
    ? "Khung giờ vừa chọn không còn trống. Vui lòng chọn giờ khác."
    : deny === "listing_inactive"
      ? "Tin đã ngừng hoạt động. Đang tìm căn khác."
      : deny === "not_renter"
        ? "Chỉ người thuê mới có thể xác nhận đặt lịch hoặc gửi tin."
        : "Thẻ không còn hợp lệ. Hãy kiểm tra hoặc tạo lại thẻ.";
}
async function recover(row: ReturnType<typeof confirmationRow>, deny: Deny, epoch: number): Promise<Loaded | null> {
  if (!row?.plan_id) return null;
  const l = loadPlan(row.plan_id);
  if (!l) return null;
  if (deny === "slot_unavailable") await reopenSlots(row.plan_id, null, epoch);
  else if (deny === "listing_inactive") await replanInactive(row.plan_id, epoch);
  return loadPlan(row.plan_id);
}
async function recreate(id: string, epoch: number, b: Brief): Promise<Reply> {
  const row = confirmationRow(id);
  if (!row || !["pending", "invalidated"].includes(row.status))
    return { ...empty(), text: "Không thể tạo lại thẻ này." };
  const loaded = row.plan_id ? loadPlan(row.plan_id) : null;
  if (
    row.plan_id &&
    (!loaded || loaded.state.waiting?.input !== "confirmation" || loaded.state.waiting.confirmation_id !== id)
  )
    return { ...empty(), text: "Thẻ này không còn là bước đang chờ của kế hoạch." };
  assertEpoch(epoch);
  const result = confirm.propose(JSON.parse(row.params_json) as Commit, row.plan_id);
  if ("deny" in result) {
    const recovered = await recover(row, result.deny, epoch);
    const r = replyFor(epoch, recovered, b, { searched: result.deny === "listing_inactive" });
    r.text = `${denyText(result.deny)} ${r.text}`;
    return r;
  }
  assertEpoch(epoch);
  if (loaded) {
    assertEpoch(epoch);
    replaceConfirmation(loaded.plan.plan_id, id, result);
  }
  // Replace the link first: cancelling the old card cannot skip the new step.
  if (row.status === "pending") {
    assertEpoch(epoch);
    confirm.cancel(id);
  }
  issued.set(result.id, { epoch, card: result });
  const r = replyFor(epoch, row.plan_id ? loadPlan(row.plan_id) : null, b);
  r.confirmation = result;
  r.text = "Đã tạo lại thẻ theo đúng tham số cũ. Hãy kiểm tra và bấm xác nhận.";
  return r;
}

async function compose(l: Loaded, request: string, turn: number, epoch: number, b: Brief): Promise<Reply> {
  const draft = output<{ listing_id: string; draft: string }>(l, "message.renderTemplate");
  const home = draft ? getListing(draft.listing_id) : null;
  if (!home) return { ...empty(), text: "Hãy chọn một căn và soạn nháp trước." };
  const id = `S${Math.max(...l.plan.subtasks.map((t) => Number(t.id.slice(1)))) + 1}`;
  const step: Plan["subtasks"][number] = {
    id,
    goal: "Viết lại nháp theo yêu cầu",
    agent: "planner",
    allowed_tools: [],
    inputs: { request },
    output_schema: { type: "object" },
    depends_on: [],
    done_when: { check: "template_valid", args: {} },
    budget: { input_tokens: 500, output_tokens: 300, model_calls: 1, timeout_ms: 30000 },
    needs_confirmation: false,
    on_failure: { max_retries: 0, fallback: "Dùng mẫu tin nhắn", replan_when: null },
  };
  l.plan.subtasks.push(step);
  l.plan.budget.input_tokens += 500;
  l.plan.budget.output_tokens += 300;
  l.plan.budget.total_tokens += 800;
  l.plan.budget.model_calls++;
  l.state.steps[id] = { status: "running", output: null, tokens_used: 0, ms: 0, note: null };
  assertEpoch(epoch);
  savePlan(l.plan, l.state, turn);
  const started = performance.now();
  const result = await callModel({
    agent: "composer",
    purpose: "custom_message",
    subtaskId: id,
    planId: l.plan.plan_id,
    turn,
    system:
      'Trả JSON {"template":"..."}, tin nhắn xin xem nhà, giữ đúng ba ô {{ten_chu}}, {{thoi_gian}}, {{tin_dang}}. Không điền tên hay giờ, không thêm cam kết.',
    user: JSON.stringify({ request }),
    maxOutput: 300,
    timeoutMs: 30000,
    budget: { total: 800, input_left: 500, output_left: 300, calls_left: 1 },
  });
  assertEpoch(epoch);
  let template: string | null = null;
  if (result.ok && !result.truncated) {
    try {
      const value: unknown = JSON.parse(result.text).template;
      const slots = ["{{ten_chu}}", "{{thoi_gian}}", "{{tin_dang}}"];
      if (
        typeof value === "string" &&
        value.length <= 400 &&
        slots.every((s) => value.split(s).length === 2) &&
        !value.replace(/\{\{(?:ten_chu|thoi_gian|tin_dang)\}\}/g, "").includes("{{")
      )
        template = value;
    } catch {
      /* Keep the deterministic draft. */
    }
  }
  // Reload under the same lock; no old state can overwrite a completed confirmation.
  l = loadPlan(l.plan.plan_id)!;
  const row = l.state.waiting?.input === "confirmation" ? confirmationRow(l.state.waiting.confirmation_id) : null;
  const params = row ? (JSON.parse(row.params_json) as Commit) : null;
  const slot = params?.action === "book_viewing" ? params.slot : null;
  const rendered = template
    ? safeText(
        template
          .replace("{{ten_chu}}", () => safeContactName(home.contact.name))
          .replace("{{tin_dang}}", () => home.title)
          .replace("{{thoi_gian}}", () => (slot ? formatSlot(slot) : "(chọn giờ)")),
      )
    : renderDraft(home, b, slot);
  const tokens = db()
    .prepare(
      "SELECT COALESCE(SUM(input_tokens + output_tokens), 0) AS n FROM calls WHERE plan_id = ? AND subtask_id = ?",
    )
    .get(l.plan.plan_id, id) as { n: number };
  l.state.steps[id] = {
    status: "done",
    output: { template, draft: rendered },
    tokens_used: tokens.n,
    ms: performance.now() - started,
    note: template ? null : "Không viết lại được; đang dùng mẫu tin nhắn.",
  };
  const draftStep = l.plan.subtasks.find((t) => t.allowed_tools.includes("message.renderTemplate"));
  if (draftStep) l.state.steps[draftStep.id].output = { listing_id: home.id, draft: rendered };
  assertEpoch(epoch);
  savePlan(l.plan, l.state, turn);
  const r = replyFor(epoch, l, b);
  r.mode = result.ok ? "model" : rt().model ? "rules" : "mock";
  return r;
}

export function handleTurn(input: { text: string } | { choice: Choice }): Promise<Reply> {
  return withTurnLock(async () => {
    const epoch = rt().epoch,
      turn = nextTurn(),
      s = getSettings(),
      uid = userId(s);
    prepareEpoch(epoch);
    let b = loadBrief(uid, s.now);
    const open = latest(true);
    const done = (r: Reply) => finish(r, turn, epoch);
    if ("choice" in input) {
      const c = input.choice;
      // Recreate is rendered by the UI too; recreate() checks ownership, status and plan step.
      // Other choices must have been offered; slots also validate the waiting state.
      if (!c || (c.type !== "recreate" && !offered(c)))
        return { ...empty(), text: "Lựa chọn không hợp lệ hoặc thuộc phiên khác." };
      if (c.type === "slot") {
        const l = loadPlan(c.plan_id);
        if (!l) return done({ ...empty(), text: "Không tìm thấy kế hoạch của phiên này." });
        if (bookingDone(l))
          return done({
            ...empty(),
            text: "Lịch xem đã được xác nhận; không thể mở lại lựa chọn giờ của lịch đã đặt.",
          });
        if (l.state.waiting?.input === "confirmation") {
          const r = replyFor(epoch, l, b);
          r.text = "Đã có thẻ xác nhận. Hãy sửa giờ trên thẻ.";
          return done(r);
        }
        if (
          l.state.waiting?.input !== "slot" ||
          !l.state.waiting.options.some((o) => o.listing_id === c.listing_id && o.slot === c.slot)
        )
          return done({ ...empty(), text: "Cặp căn và giờ không thuộc các lựa chọn đang chờ." });
        await resumePlan(c.plan_id, { listing_id: c.listing_id, slot: c.slot }, epoch);
        return done(replyFor(epoch, loadPlan(c.plan_id), b));
      }
      if (c.type === "recreate") return done(await recreate(c.confirmation_id, epoch, b));
      if (c.type === "brief") {
        const ops = c.ops.map((op) => ({ ...op, quote: "Chọn tiêu chí", inferred: false })) as Op[];
        // Once no conflict is left, the request that the conflict paused carries on with its own steps.
        const paused = open ? null : held();
        const settled = !Object.values(applyOps(b, ops, context(turn)).brief).some((x) => x.conflict);
        const resume = paused && settled ? paused : null;
        if (resume) hold(null);
        const u: Understanding = {
          source: "rules",
          ops,
          steps: resume?.steps ?? ["search"],
          when: resume?.when ?? null,
          ...(resume?.limit ? { limit: resume.limit } : {}),
          ref: null,
          unclear: [],
        };
        const l = await begin(u, randomUUID(), turn, epoch, open);
        b = loadBrief(uid, s.now);
        return done(replyFor(epoch, l, b, { searched: true }));
      }
      if (c.type === "send_draft") {
        const l = loadPlan(c.plan_id);
        if (!l) return done({ ...empty(), text: "Kế hoạch không thuộc phiên này." });
        const draft = output<{ listing_id: string; draft: string }>(l, "message.renderTemplate");
        if (!draft) return done({ ...empty(), text: "Chưa có nháp để gửi." });
        if (open && !bookingDone(open))
          return done({ ...replyFor(epoch, open, b), text: "Hãy hoàn tất hoặc hủy thẻ đặt lịch trước khi gửi nháp." });
        const u: Understanding = {
          source: "rules",
          ops: [],
          steps: ["send_message"],
          when: null,
          ref: null,
          unclear: [],
        };
        const next = await begin(u, randomUUID(), turn, epoch, null, draft.listing_id);
        return done(replyFor(epoch, next, b, { searched: true }));
      }
      const home = getListing(c.listing_id);
      if (!home || home.status !== "active") return done({ ...empty(), text: "Tin không còn hoạt động." });
      if (c.step === "listing_detail") return done({ ...empty(), text: `${home.title}: ${home.description}` });
      const u: Understanding = {
        source: "rules",
        ops: [],
        steps: [c.step, "draft_message"],
        when: open?.state.request.when ?? null,
        ref: null,
        unclear: [],
      };
      if (open) closePlan(open.plan.plan_id, epoch);
      const l = await begin(u, randomUUID(), turn, epoch, null, home.id);
      return done(replyFor(epoch, l, b, { searched: true }));
    }
    const text = safeText(input.text, undefined, listingPhoneRedactor());
    saveMessage("user", { text }, turn, epoch);
    // A new message replaces any request that an earlier conflict question paused.
    hold(null);
    const folded = fold(text);
    const echo = draftEcho(text);
    if (echo)
      return done({
        ...empty(),
        text: "Đây là bản nháp mình vừa soạn, chưa gửi cho ai. Muốn gửi, bạn bấm nút Gửi nháp rồi xác nhận trên thẻ.",
        quick: echo.quick,
        mode: rt().model ? "rules" : "mock",
      });
    if (
      /\b(?:ok|okay|dong y|xac nhan|dat di|book it)\b/.test(folded) &&
      !/\d/.test(folded) &&
      open?.state.waiting?.input === "confirmation"
    ) {
      const r = replyFor(epoch, open, b);
      r.text = "Hãy kiểm tra và bấm nút Xác nhận trên thẻ để đặt lịch hoặc gửi tin.";
      return done(r);
    }
    const planId = randomUUID(),
      budget = newBudget(),
      known = getKnown(uid),
      shown = getLastShown(uid);
    const vocab = { areas: [...new Set(listActive().map((x) => x.area))], places: listPlaces() };
    const rules = byRules(text, vocab);
    const directInfo =
      !rules.ops.length &&
      rules.steps.length > 0 &&
      rules.steps.every((x) => ["listing_detail", "deposit_guide", "out_of_scope", "show_new"].includes(x));
    const u: Understanding =
      /\bco can nao moi(?: khong)?\b/.test(folded) && !rules.ops.length
        ? { ...rules, source: "rules", steps: ["show_new"], unclear: [] }
        : directInfo
          ? { ...rules, source: "rules", unclear: [] }
          : await understand(text, {
              vocab,
              known: Object.values(b)
                .filter((c) => c.status !== "missing")
                .map((c) => c.key),
              pending: open?.state.waiting?.input ?? null,
              shown: shown?.ids.length ?? 0,
              now: s.now,
              turn,
              planId,
              budget,
            });
    assertEpoch(epoch);
    // Nothing in the message became a criterion, step, listing or date: state what the assistant covers instead of
    // searching every listing with an empty brief.
    // A criterion the user stated but whose value cannot be used is asked about, not called out of scope.
    const unusable = u.unclear.find((x) => x.kind === "vague_value" && x.key);
    const bare = !u.ops.length && !u.steps.length && u.ref === null && !u.when;
    if (bare && !unusable) u.steps = ["out_of_scope"];
    const mode: Reply["mode"] = u.source === "model" ? "model" : rt().model ? "rules" : "mock";
    const respond = (r: Reply) => {
      r.mode = mode;
      return done(r);
    };
    if (bare && unusable?.key) {
      const label = criterionLabels[unusable.key].toLowerCase();
      return respond({
        ...empty(),
        text: unusable.detail,
        question: unusable.key.startsWith("budget_")
          ? `Bạn muốn đặt ${label} bao nhiêu mỗi tháng`
          : `Bạn muốn đặt ${label} thế nào`,
      });
    }
    const info =
      u.steps.length &&
      u.steps.every((x) => ["listing_detail", "show_new", "deposit_guide", "out_of_scope"].includes(x));
    const searches = u.steps.includes("search");
    // References in a search sentence belong to its new ranking, never history.
    let selected = searches ? undefined : u.ref !== null ? shown?.ids[u.ref - 1] : shown?.ids[0];
    if (!searches && u.ref !== null && (!selected || shown?.sessionId !== s.sessionId)) {
      const home = selected ? getListing(selected) : null;
      const r = empty();
      r.text = home ? `Bạn đang nhắc tới "${home.title}" từ phiên trước.` : "Số thứ tự nằm ngoài danh sách đang hiện.";
      r.question = "Bạn chọn căn nào";
      r.quick = pickButtons(shown?.ids ?? [], u.steps.includes("book_viewing") ? "book_viewing" : "listing_detail");
      return respond(r);
    }
    // A bare reference ("căn thứ 2 đi") names a home but no action: ask which action instead of searching again.
    if (selected && u.ref !== null && !u.ops.length && !u.steps.length && !u.when) {
      const home = getListing(selected);
      if (home?.status === "active") {
        const r = empty();
        r.text = `Bạn đang chọn căn số ${u.ref}: "${home.title}".`;
        r.question = "Bạn muốn xem chi tiết, đặt lịch xem hay soạn tin cho chủ nhà";
        r.quick = (
          [
            ["Xem chi tiết", "listing_detail"],
            ["Đặt lịch xem", "book_viewing"],
            ["Soạn tin cho chủ nhà", "draft_message"],
          ] as const
        ).map(([label, step]) => ({ label, choice: { type: "pick" as const, listing_id: home.id, step } }));
        return respond(r);
      }
    }
    if (info) {
      if (u.steps.includes("show_new"))
        return respond(replyFor(epoch, null, b, { searched: true, known, showNew: true, limit: u.limit }));
      const home = selected ? getListing(selected) : null;
      const r = empty();
      r.text = u.steps.includes("deposit_guide")
        ? "Hãy xác minh chủ nhà, kiểm tra giấy tờ và điều khoản hoàn cọc trước khi ký. Trợ lý chỉ hướng dẫn, chưa thực hiện đặt cọc hay ký hợp đồng."
        : u.steps.includes("listing_detail") && home
          ? `${home.title}: ${home.description}`
          : u.steps.includes("out_of_scope")
            ? "Yêu cầu này nằm ngoài phạm vi, mình chưa hỗ trợ được. Mình giúp tìm nhà thuê, so sánh, soạn tin và chuẩn bị lịch xem."
            : "Mình hỗ trợ tìm nhà, so sánh, soạn tin và chuẩn bị lịch xem.";
      return respond(r);
    }
    let searchApplied: ReturnType<typeof applyOps> | undefined;
    if (searches && u.ref !== null && u.ref > 1) {
      const applied = (searchApplied = applyOps(b, u.ops, context(turn)));
      const matches = search(listActive(), applied.brief).matches;
      const commute = applied.brief.commute_to.value as Values["commute_to"] | null;
      const place = commute && !u.unclear.some((issue) => issue.unknownPlace) ? findPlace(commute) : null;
      const limit = u.limit ?? defaultListingLimit;
      try {
        selected = rank(matches, applied.brief, place ? distancesKm(matches, place) : null, s.now, limit)[u.ref - 1]
          ?.id;
      } catch {
        selected = rankByPrice(matches, s.now, limit)[u.ref - 1]?.id;
      }
      if (!selected) {
        if (open) closePlan(open.plan.plan_id, epoch);
        // Search with the new criteria, but do not select a different home or
        // create a commitment while the requested rank is outside the display.
        const safe = { ...u, steps: u.steps.filter((step) => ["search", "compare", "distance"].includes(step)) };
        const l = await begin(safe, planId, turn, epoch);
        const r = replyFor(epoch, l, loadBrief(uid, s.now), { searched: true, unclear: u.unclear });
        r.text += " Số thứ tự nằm ngoài danh sách đang hiện.";
        r.question = "Bạn chọn căn nào";
        r.quick = pickButtons(
          r.cards.map((c) => c.listing_id),
          u.steps.includes("book_viewing") ? "book_viewing" : "listing_detail",
        );
        return respond(r);
      }
    }
    if (u.steps.includes("custom_message")) {
      let l = open;
      if (!l || !output(l, "message.renderTemplate"))
        l = await begin({ ...u, ops: [], steps: ["draft_message"] }, planId, turn, epoch, null, selected ?? null);
      return done(await compose(l, text, turn, epoch, b));
    }
    if (u.when && !u.ops.length && !u.steps.some((x) => ["search", "book_viewing", "send_message"].includes(x))) {
      const l = open ?? latest();
      if (l?.plan.subtasks.some((t) => t.waits_for)) {
        if (bookingDone(l))
          return respond({
            ...empty(),
            text: "Lịch xem đã được xác nhận; không thể mở lại lựa chọn giờ của lịch đã đặt.",
          });
        const matches =
          l.state.waiting?.input === "slot"
            ? l.state.waiting.options.filter(
                (o) =>
                  (!u.when?.from || o.slot.slice(0, 10) >= u.when.from) &&
                  (!u.when?.to || o.slot.slice(0, 10) <= u.when.to) &&
                  (!u.when?.time || o.slot.slice(11, 16) === u.when.time) &&
                  !u.when?.issue,
              )
            : [];
        if (matches.length === 1) await resumePlan(l.plan.plan_id, matches[0], epoch);
        else await reopenSlots(l.plan.plan_id, u.when, epoch);
        return respond(replyFor(epoch, loadPlan(l.plan.plan_id), b));
      }
    }
    const applied = searchApplied ?? applyOps(b, u.ops, context(turn));
    // An exploratory district question preserves the brief and the primary ranking for references.
    const area = u.ops.find((op) => op.key === "areas");
    const exploringArea =
      area &&
      area.op !== "replace" &&
      area.op !== "add" &&
      u.ops.every((op) => op.key === "areas") &&
      !u.steps.some((step) => ["book_viewing", "send_message", "draft_message"].includes(step)) &&
      /\b(?:thi sao|ra sao|the nao)\b|\b(?:co|con)\b.*\b(?:khong|ko)\b/.test(folded);
    if (exploringArea) {
      const trial = applyOps(b, [{ ...area, op: "replace" }], context(turn)).brief;
      const r = replyFor(epoch, null, trial, { limit: u.limit });
      r.question = `Thêm ${valueText(area.value)} vào khu vực hay đổi hẳn`;
      r.quick = [
        { label: "Thêm vào", choice: { type: "brief", ops: [{ op: "add", key: "areas", value: area.value }] } },
        { label: "Đổi hẳn", choice: { type: "brief", ops: [{ op: "replace", key: "areas", value: area.value }] } },
      ];
      return respond(r);
    }
    if (open && applied.changes.length && !u.rejectedQuotes) {
      const l = await begin(u, planId, turn, epoch, open, u.ref !== null ? (selected ?? null) : null);
      return respond(replyFor(epoch, l, loadBrief(uid, s.now), { searched: true, unclear: u.unclear }));
    }
    // An ambiguous reference or missing essential criterion may search, but cannot propose a commitment.
    const blocked =
      applied.brief.areas.status === "missing" ||
      applied.brief.budget_max.status === "missing" ||
      u.rejectedQuotes ||
      u.unclear.some(
        (x) => x.kind === "reference" || x.unknownArea || (x.key === "pets" && x.detail.includes("mâu thuẫn")),
      );
    const understood = blocked
      ? { ...u, steps: u.steps.filter((x) => x !== "book_viewing" && x !== "send_message") }
      : u;
    if (!understood.steps.length) understood.steps = ["search"];
    if (applied.conflicts.some((key) => u.ops.some((op) => op.key === key))) {
      assertEpoch(epoch);
      saveBrief(uid, applied.brief);
      hold({ steps: understood.steps, when: u.when, ...(u.limit ? { limit: u.limit } : {}) });
      return respond(replyFor(epoch, null, applied.brief, { searched: true, unclear: u.unclear, limit: u.limit }));
    }
    if (open) closePlan(open.plan.plan_id, epoch);
    // Sending without a rank or new criteria means the draft already shown, not the top-ranked home.
    const drafted =
      u.ref === null && !searches && !u.ops.length && understood.steps.includes("send_message") ? latestDraft() : null;
    const target = u.ref !== null ? (selected ?? null) : (drafted?.listing_id ?? null);
    const l = await begin(understood, planId, turn, epoch, null, target);
    return respond(
      replyFor(epoch, l, loadBrief(uid, s.now), {
        searched: true,
        known,
        showNew: u.steps.includes("show_new"),
        unclear: u.unclear,
      }),
    );
  });
}

export function handleConfirm(input: {
  id: string;
  token?: string;
  action: "confirm" | "edit" | "cancel" | "reissue";
  params?: Commit;
}): Promise<{
  result: Card | { ok: true; ref: string; audit_id: string } | { ok: true } | { ok: false; deny: Deny };
  next: Reply | null;
}> {
  return withTurnLock(async () => {
    const epoch = rt().epoch,
      turn = nextTurn(),
      row = confirmationRow(input.id);
    prepareEpoch(epoch);
    assertEpoch(epoch);
    let result: Card | { ok: true; ref: string; audit_id: string } | { ok: true } | { ok: false; deny: Deny };
    if (input.action === "confirm") result = confirm.execute(input.id, input.token ?? "");
    else if (input.action === "cancel") {
      if (!row || row.status !== "pending") result = { ok: false, deny: "not_pending" };
      else {
        confirm.cancel(input.id);
        result = { ok: true };
      }
    } else {
      const card =
        input.action === "reissue"
          ? confirm.reissue(input.id)
          : input.params
            ? confirm.edit(input.id, input.token ?? "", input.params)
            : { deny: "invalid_params" as const };
      result = "deny" in card ? { ok: false, deny: card.deny } : card;
    }
    assertEpoch(epoch);
    if ("token" in result) issued.set(result.id, { epoch, card: result });
    let l = row?.plan_id ? loadPlan(row.plan_id) : null;
    const b = loadBrief(userId(getSettings()), getSettings().now);
    let next: Reply | null = null;
    if ("ok" in result && !result.ok) {
      if (["slot_unavailable", "listing_inactive"].includes(result.deny)) {
        l = await recover(row, result.deny, epoch);
        next = replyFor(epoch, l, b, { searched: result.deny === "listing_inactive" });
        next.text = `${denyText(result.deny)} ${next.text}`;
      } else if (row && ["not_pending", "listing_changed"].includes(result.deny)) {
        next = {
          ...empty(),
          text: denyText(result.deny),
          quick: [{ label: "Tạo lại thẻ", choice: { type: "recreate", confirmation_id: row.id } }],
        };
      }
    } else if (l && (input.action === "confirm" || input.action === "cancel")) {
      await runPlan(l.plan, l.state, epoch);
      l = loadPlan(l.plan.plan_id);
      next = replyFor(epoch, l, b);
      next.text = input.action === "confirm" ? "Đã xác nhận đúng nội dung trên thẻ." : "Đã hủy thẻ.";
    }
    if (next) next = finish(next, turn, epoch);
    return { result, next };
  });
}
