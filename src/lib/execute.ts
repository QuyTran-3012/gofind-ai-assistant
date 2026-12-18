import { applyOps, loadBrief, saveBrief, type Brief, type Op, type Values } from "./brief";
import { cancel, freeSlots, propose, type Commit } from "./confirm";
import { db } from "./db";
import type { When } from "./dates";
import type { Understanding } from "./extract";
import { findPlace, getListing, listActive, type Listing } from "./listings";
import { buildPlan, dateRange, validatePlan, type Plan, type Schema, type Subtask } from "./plan";
import { loadPlan, savePlan, renderDraft, type PlanState, type SlotOption, type StepState } from "./plan-state";
import { maskText } from "./phone";
import { distancesKm, rank, rankByPrice, search, type Ranked } from "./rank";
import { assertEpoch, StaleEpochError } from "./runtime";
import { getSettings, userId } from "./settings";

type ObjectOutput = Record<string, unknown>;
type Context = { p: Plan; s: PlanState; step: Subtask; input: ObjectOutput; epoch: number };
const fresh = (): StepState => ({ status: "pending", output: null, tokens_used: 0, ms: 0, note: null });
export class ListingInactiveError extends Error {
  constructor() {
    super("Tin đã ngừng hoạt động.");
    this.name = "ListingInactiveError";
  }
}
function active(id: string): Listing {
  const l = getListing(id);
  if (!l || l.status !== "active") throw new ListingInactiveError();
  return l;
}
function turn(planId: string): number {
  return (db().prepare("SELECT turn FROM plans WHERE id = ?").get(planId) as { turn: number } | undefined)?.turn ?? 0;
}
function requiredPlan(id: string) {
  const loaded = loadPlan(id);
  if (!loaded) throw new Error("Không tìm thấy kế hoạch của phiên này.");
  return loaded;
}
function output(s: PlanState, id: string): ObjectOutput {
  return (s.steps[id]?.output ?? {}) as ObjectOutput;
}
function byTool(p: Plan, tool: string): Subtask | undefined {
  return p.subtasks.find((s) => s.allowed_tools.includes(tool));
}
function resolve(value: unknown, p: Plan, s: PlanState): unknown {
  if (typeof value === "string" && /^\$S\d+\./.test(value)) {
    const path = value
      .slice(1)
      .replace(/\[(\d+)\]/g, ".$1")
      .split(".");
    let result: unknown = output(s, path.shift()!);
    for (const key of path) {
      if (result === null || typeof result !== "object") return undefined;
      result = (result as ObjectOutput)[key];
    }
    return result;
  }
  if (Array.isArray(value)) return value.map((v) => resolve(v, p, s));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolve(v, p, s)]));
  return value;
}
function briefOf(p: Plan, s: PlanState): Brief {
  const step = byTool(p, "brief.apply")!;
  return output(s, step.id).brief as Brief;
}
function ranked(p: Plan, s: PlanState): Ranked[] {
  const step = byTool(p, "rank.score");
  return step ? ((output(s, step.id).ranked as Ranked[]) ?? []) : [];
}
function selected(p: Plan, s: PlanState): string {
  const slotStep = byTool(p, "listings.getSlots");
  return (slotStep ? (resolve(slotStep.inputs.listing_id, p, s) as string) : null) ?? ranked(p, s)[0]?.id;
}
/** The user's next booked viewing of this home, so a later message still names the agreed time. */
function bookedSlot(listingId: string): string | null {
  const s = getSettings();
  const now = Date.parse(s.now);
  const rows = db()
    .prepare("SELECT slot FROM bookings WHERE listing_id = ? AND user_id = ?")
    .all(listingId, userId(s)) as { slot: string }[];
  return (
    rows
      .map((row) => row.slot)
      .filter((slot) => Date.parse(slot) > now)
      .sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null
  );
}
function draft(listingId: string, b: Brief, slot: string | null, sending = false): string {
  return renderDraft(active(listingId), b, slot, sending);
}
function refreshDraft(p: Plan, s: PlanState, id: string, slot: string | null, sending = false): string {
  const text = draft(id, briefOf(p, s), slot, sending);
  const step = byTool(p, "message.renderTemplate");
  if (step) s.steps[step.id].output = { listing_id: id, draft: text };
  return text;
}

async function slotOptions(p: Plan, s: PlanState, slotStep: Subtask): Promise<SlotOption[]> {
  const current = output(s, slotStep.id) as { listing_id: string; slots: string[] };
  if (current.slots.length) return current.slots.map((slot) => ({ listing_id: current.listing_id, slot }));
  const options = (await freeSlots(current.listing_id)).map((slot) => ({ listing_id: current.listing_id, slot }));
  for (const listing of ranked(p, s).filter((l) => l.id !== current.listing_id)) {
    if (getListing(listing.id)?.status !== "active") continue;
    options.push(
      ...(await freeSlots(listing.id, slotStep.inputs.from as string, slotStep.inputs.to as string)).map((slot) => ({
        listing_id: listing.id,
        slot,
      })),
    );
  }
  return options;
}

function waitForSlot(p: Plan, s: PlanState, step: Subtask, options: SlotOption[]): void {
  if (options.length) {
    s.waiting = { step: step.id, input: "slot", options };
  } else {
    s.waiting = null;
    for (const booking of p.subtasks.filter((t) => t === step || t.depends_on.includes(step.id))) {
      if (s.steps[booking.id].status === "done") continue;
      s.steps[booking.id].status = "skipped";
      s.steps[booking.id].note = "Không còn khung giờ trống ở các căn phù hợp. Phần đặt lịch đã dừng.";
    }
  }
}

/** The schema subset used by the fixed catalogue, including nested required fields. */
export function matchesSchema(value: unknown, schema: Schema): boolean {
  if ("const" in schema && value !== schema.const) return false;
  if (schema.enum && !schema.enum.includes(value)) return false;
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  if (
    types.length &&
    !types.some((type) =>
      type === "null"
        ? value === null
        : type === "array"
          ? Array.isArray(value)
          : type === "object"
            ? value !== null && typeof value === "object" && !Array.isArray(value)
            : type === "integer"
              ? typeof value === "number" && Number.isInteger(value)
              : type === "number"
                ? typeof value === "number" && Number.isFinite(value)
                : typeof value === type,
    )
  )
    return false;
  if (
    typeof value === "string" &&
    ((schema.maxLength !== undefined && value.length > schema.maxLength) ||
      (schema.format === "date-time" && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?\+07:00$/.test(value)))
  )
    return false;
  if (Array.isArray(value))
    return (
      (schema.maxItems === undefined || value.length <= schema.maxItems) &&
      (!schema.items || value.every((v) => matchesSchema(v, schema.items!)))
    );
  if (value && typeof value === "object") {
    const object = value as ObjectOutput;
    if (schema.required?.some((key) => !Object.hasOwn(object, key))) return false;
    for (const [key, child] of Object.entries(object)) {
      const spec = schema.properties?.[key] ?? schema.additionalProperties;
      if (spec && !matchesSchema(child, spec)) return false;
    }
  }
  return true;
}

// All dispatch is through these fixed names. There is deliberately no confirm.execute tool.
const tools: Record<string, (c: Context) => unknown | Promise<unknown>> = {
  "brief.apply": ({ p, s, input, epoch }) => {
    const settings = getSettings(),
      id = userId(settings);
    const result = applyOps(loadBrief(id, settings.now), input.ops as Op[], {
      now: settings.now,
      session: settings.sessionId,
      turn: turn(p.plan_id),
      kind: "chat",
    });
    assertEpoch(epoch);
    saveBrief(id, result.brief);
    const slotStep = byTool(p, "listings.getSlots");
    const assumptions =
      !s.request.when?.from || s.request.when.issue
        ? slotStep
          ? [
              `${s.request.when?.issue ? `Ngày "${s.request.when.quote}" không hợp lệ hoặc đã qua. ` : ""}Tìm lịch trong 7 ngày kể từ hôm nay.`,
            ]
          : []
        : [];
    return {
      brief: result.brief,
      conflicts: result.conflicts.map((key) => ({ key, ...result.brief[key].conflict })),
      assumptions,
    };
  },
  "listings.search": ({ input }) => {
    const result = search(listActive(), input.brief as Brief);
    return { matches: result.matches.map((l) => l.id), merged: result.merged, unknown_pet_count: result.unknownPets };
  },
  "places.resolve": ({ input }) =>
    input.place ? findPlace((input.place as { value: Values["commute_to"] }).value) : null,
  "geo.distance": async (c) => {
    const criterion = c.input.place as { value: Values["commute_to"] | null } | undefined;
    const place = criterion?.value ? findPlace(criterion.value) : null;
    return {
      place_id: place?.id ?? null,
      distances_km: place ? distancesKm((c.input.listing_ids as string[]).map(active), place) : {},
      estimated: true,
    };
  },
  "listings.get": ({ input }) => (input.listing_ids as string[]).map(active),
  "rank.score": ({ p, input }) => ({
    ranked: rank(
      (input.listing_ids as string[]).map(active),
      input.brief as Brief,
      (input.distances_km as Record<string, number> | null) ?? null,
      p.now,
      input.limit as number,
    ),
  }),
  "listings.getSlots": async ({ input }) => {
    active(input.listing_id as string);
    return {
      listing_id: input.listing_id,
      slots: await freeSlots(input.listing_id as string, input.from as string, input.to as string),
    };
  },
  "message.renderTemplate": async ({ input }) => {
    const listing = await getListing(input.listing_id as string);
    if (!listing || listing.status !== "active") throw new ListingInactiveError();
    return { listing_id: listing.id, draft: renderDraft(listing, input.brief as Brief, null) };
  },
  "confirm.propose": async ({ p, s, step, input, epoch }) => {
    let params: Commit;
    if (step.waits_for) {
      const slotStep = byTool(p, "listings.getSlots")!;
      const slotsOutput = output(s, slotStep.id) as { listing_id: string; slots: string[] };
      active(slotsOutput.listing_id);
      const options = await slotOptions(p, s, slotStep);
      const chosen =
        typeof input.slot === "string" && !input.slot.startsWith("$")
          ? { listing_id: input.listing_id as string, slot: input.slot }
          : null;
      const preferred = step.waits_for.preferred_time;
      const matching = preferred
        ? options.filter((o) => o.listing_id === slotsOutput.listing_id && o.slot.slice(11, 16) === preferred)
        : options;
      const auto =
        step.waits_for.auto_fill_when_single && slotsOutput.slots.length > 0 && matching.length === 1
          ? matching[0]
          : null;
      const choice = chosen ?? auto;
      if (!choice || !options.some((o) => o.listing_id === choice.listing_id && o.slot === choice.slot)) {
        waitForSlot(p, s, step, options);
        return null;
      }
      assertEpoch(epoch);
      active(choice.listing_id);
      slotStep.inputs.listing_id = choice.listing_id;
      refreshDraft(p, s, choice.listing_id, choice.slot);
      params = { action: "book_viewing", ...choice };
    } else {
      const bookingStep = p.subtasks.find(
        (t) => t.needs_confirmation && t.output_schema.required?.includes("booking_id"),
      );
      let slot: string | null = null;
      // Without a slot step the card sends the S6 draft, so it names the home that draft was written for.
      let listingId = byTool(p, "listings.getSlots")
        ? selected(p, s)
        : ((input.listing_id as string | undefined) ?? selected(p, s));
      if (bookingStep && s.steps[bookingStep.id].status === "done") {
        const proposal = output(s, bookingStep.depends_on[0]).params as Extract<Commit, { action: "book_viewing" }>;
        listingId = proposal.listing_id;
        slot = proposal.slot;
      }
      slot ??= bookedSlot(listingId);
      params = { action: "send_message", listing_id: listingId, body: refreshDraft(p, s, listingId, slot, true) };
    }
    assertEpoch(epoch);
    const result = propose(params, p.plan_id);
    if ("deny" in result) {
      if (result.deny === "listing_inactive") throw new ListingInactiveError();
      if (result.deny === "slot_unavailable" && step.waits_for) {
        const slotStep = byTool(p, "listings.getSlots")!;
        const listingId = params.listing_id;
        const slots = await freeSlots(listingId, slotStep.inputs.from as string, slotStep.inputs.to as string);
        assertEpoch(epoch);
        s.steps[slotStep.id].output = { listing_id: listingId, slots };
        step.inputs = { listing_id: "$user_choice.listing_id", slot: "$user_choice.slot" };
        step.waits_for.auto_fill_when_single = false;
        refreshDraft(p, s, listingId, null);
        waitForSlot(p, s, step, await slotOptions(p, s, slotStep));
        s.steps[step.id].note ??= "Khung giờ vừa chọn không còn trống; vui lòng chọn giờ khác.";
        return null;
      }
      throw new Error(`Không tạo được thẻ: ${result.deny}`);
    }
    return { confirmation_id: result.id, params: result.params };
  },
};
const checks: Record<string, (value: ObjectOutput, c: Context) => boolean> = {
  schema_valid_and_quotes_in_message: () => true, // S0 was checked by understand(), before startPlan.
  every_op_applied_or_in_conflicts: (o, c) =>
    (c.input.ops as Op[]).every((op) => {
      const criterion = (o.brief as Brief)[op.key];
      return criterion && (criterion.status !== "missing" || op.op === "clear");
    }),
  all_match_hard_filters: (o, c) => {
    const expected = search(listActive(), c.input.brief as Brief).matches.map((l) => l.id);
    return JSON.stringify(o.matches) === JSON.stringify(expected);
  },
  distance_for_every_listing_or_place_unknown: (o, c) =>
    o.place_id === null ||
    (c.input.listing_ids as string[]).every((id) => typeof (o.distances_km as ObjectOutput)[id] === "number"),
  ranked_count_equals_min_of_limit_and_matches: (o, c) =>
    (o.ranked as Ranked[]).length ===
    Math.min(c.step.done_when.args.limit as number, (c.input.listing_ids as string[]).length),
  all_slots_in_range: (o, c) =>
    (o.slots as string[]).every(
      (slot) =>
        slot.slice(0, 10) >= (c.step.done_when.args.from as string) &&
        slot.slice(0, 10) <= (c.step.done_when.args.to as string),
    ),
  draft_has_time_slot_and_no_phone: (o) =>
    typeof o.draft === "string" && maskText(o.draft) === o.draft && o.draft.includes("(chọn giờ)"),
  pending_confirmation_matches_params: (o) => {
    const row = db()
      .prepare("SELECT params_json FROM confirmations WHERE id = ? AND status = 'pending'")
      .get(o.confirmation_id as string) as { params_json: string } | undefined;
    return !!row && JSON.stringify(o.params) === row.params_json;
  },
  booking_equals_confirmed_params: () => false,
  message_equals_confirmed_params: () => false,
};

export function startPlan(
  p: Plan,
  u: Understanding,
  at: { turn: number; ms: number },
  epoch: number,
  replans = 0,
): PlanState {
  assertEpoch(epoch);
  const stopped = replans > p.max_replans;
  if (stopped) {
    u = { ...u, steps: ["search", "compare"] };
    Object.assign(p, buildPlan(u, { planId: p.plan_id, taskId: p.task_id, now: p.now, listingId: null }));
    replans = 0;
  }
  const errors = validatePlan(p);
  if (errors.length) throw new Error(errors.join("; "));
  const steps = Object.fromEntries(p.subtasks.map((step) => [step.id, fresh()]));
  const calls = db()
    .prepare(
      `SELECT COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens, COALESCE(SUM(latency_ms), 0) AS ms FROM calls
    WHERE plan_id = ? AND subtask_id = 'S0'`,
    )
    .get(p.plan_id) as { tokens: number; ms: number };
  const ops = u.message === undefined ? u.ops : u.ops.filter((op) => op.quote.trim() && u.message!.includes(op.quote));
  const rejectedQuotes = u.rejectedQuotes || ops.length !== u.ops.length;
  steps.S0 = {
    status: rejectedQuotes ? "failed" : "done",
    output: { ops: structuredClone(ops), steps: [...u.steps], unclear: u.unclear.map((x) => x.key ?? "intent") },
    tokens_used: calls.tokens,
    // The planner call finished before the plan existed; its wait belongs to S0.
    ms: at.ms + calls.ms,
    note: rejectedQuotes
      ? "Chỉ dùng tiêu chí có trích dẫn kiểm chứng được. Phần còn lại cần làm rõ."
      : stopped
        ? "Phần đặt lịch đã dừng vì đã đổi tiêu chí quá 2 lần."
        : u.source === "fallback"
          ? "fallback"
          : null,
  };
  if (!matchesSchema(steps.S0.output, p.subtasks[0].output_schema)) throw new Error("Output S0 không hợp lệ.");
  const s: PlanState = {
    steps,
    waiting: null,
    replans,
    request: { steps: [...u.steps], when: u.when ? { ...u.when } : null, limit: u.limit },
  };
  assertEpoch(epoch);
  savePlan(p, s, at.turn);
  return s;
}

export async function runPlan(p: Plan, s: PlanState, epoch: number): Promise<PlanState> {
  assertEpoch(epoch);
  while (true) {
    let changed = false;
    // S1 may apply the verified subset when S0 rejects an ungrounded operation.
    const dependencyDone = (step: Subtask, id: string) =>
      s.steps[id].status === "done" ||
      (id === "S0" &&
        step.allowed_tools.includes("brief.apply") &&
        s.steps.S0.status === "failed" &&
        s.steps.S0.output !== null);
    for (const step of p.subtasks) {
      if (
        s.steps[step.id].status === "pending" &&
        step.depends_on.some((id) => !dependencyDone(step, id) && ["failed", "skipped"].includes(s.steps[id].status))
      ) {
        s.steps[step.id].status = "skipped";
        changed = true;
      }
    }
    const ready = p.subtasks.filter(
      (step) => s.steps[step.id].status === "pending" && step.depends_on.every((id) => dependencyDone(step, id)),
    );
    // An earlier card keeps priority even while its dependencies are still running.
    const firstCard = p.subtasks
      .filter(
        (step) =>
          step.allowed_tools.includes("confirm.propose") &&
          ["pending", "running", "waiting_user"].includes(s.steps[step.id].status),
      )
      .sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))[0];
    const batch = ready.filter(
      (step) =>
        !step.needs_confirmation &&
        (!step.allowed_tools.includes("confirm.propose") || (!s.waiting && step === firstCard)),
    );
    // Commit steps can enter waiting but are never dispatched to tools.
    if (!s.waiting) {
      const commit = ready.find((step) => step.needs_confirmation);
      if (commit) {
        const id = (resolve(commit.inputs, p, s) as ObjectOutput).confirmation_id;
        if (typeof id !== "string") throw new Error("Bước cam kết thiếu thẻ xác nhận.");
        s.steps[commit.id].status = "waiting_user";
        s.waiting = { step: commit.id, input: "confirmation", confirmation_id: id };
        changed = true;
      }
    }
    const permitted = s.waiting ? batch.filter((step) => !step.allowed_tools.includes("confirm.propose")) : batch;
    const results = await Promise.allSettled(
      permitted.map(async (step) => {
        const state = s.steps[step.id],
          started = performance.now();
        state.status = "running";
        try {
          const input = resolve(step.inputs, p, s) as ObjectOutput;
          const context: Context = { p, s, step, input, epoch };
          if (
            !step.allowed_tools.length ||
            step.allowed_tools.some((name) => !Object.hasOwn(tools, name)) ||
            !Object.hasOwn(checks, step.done_when.check)
          ) {
            throw new Error("Tên công cụ hoặc phép kiểm không hợp lệ.");
          }
          assertEpoch(epoch);
          const tool = step.allowed_tools.at(-1)!;
          const valid = (value: unknown) =>
            matchesSchema(value, step.output_schema) && checks[step.done_when.check](value as ObjectOutput, context);
          let result: unknown;
          try {
            result = await tools[tool](context);
            assertEpoch(epoch);
            if (s.steps[step.id].status === "skipped") return;
            if (s.waiting?.step !== step.id && !valid(result))
              throw new Error("Kết quả không đạt điều kiện hoàn thành.");
          } catch (error) {
            if (error instanceof StaleEpochError || error instanceof ListingInactiveError) throw error;
            if (tool === "rank.score") {
              result = {
                ranked: rankByPrice((input.listing_ids as string[]).map(active), p.now, input.limit as number),
              };
            } else if (tool === "geo.distance") {
              result = { place_id: null, distances_km: {}, estimated: true };
            } else throw error;
            if (!valid(result)) throw error;
            state.note = step.on_failure.fallback;
          }
          assertEpoch(epoch);
          if (s.steps[step.id].status === "skipped") return;
          if (s.waiting?.input === "slot" && s.waiting.step === step.id) {
            state.status = "waiting_user";
            state.output = null;
          } else {
            state.status = "done";
            state.output = result;
            if (step.when_empty && (result as { matches: string[] }).matches.length === 0) {
              for (const id of step.when_empty.skip) s.steps[id].status = "skipped";
            }
          }
        } catch (error) {
          if (error instanceof StaleEpochError || error instanceof ListingInactiveError) throw error;
          state.status = "failed";
          state.note = step.on_failure.fallback;
        } finally {
          state.ms += performance.now() - started;
        }
      }),
    );
    assertEpoch(epoch);
    for (const result of results) {
      if (result.status === "rejected") {
        if (result.reason instanceof ListingInactiveError) return replanInactive(p.plan_id, epoch);
        throw result.reason;
      }
    }
    if (changed || permitted.length) {
      assertEpoch(epoch);
      savePlan(p, s, turn(p.plan_id));
    }
    if (!permitted.length && !changed) return s;
  }
}

export async function resumePlan(planId: string, input: SlotOption, epoch: number): Promise<PlanState> {
  assertEpoch(epoch);
  const { plan: p, state: s } = requiredPlan(planId);
  if (
    s.waiting?.input !== "slot" ||
    !s.waiting.options.some((o) => o.listing_id === input.listing_id && o.slot === input.slot)
  ) {
    throw new Error("Lựa chọn căn và giờ không hợp lệ.");
  }
  try {
    active(input.listing_id);
  } catch (e) {
    if (e instanceof ListingInactiveError) return replanInactive(planId, epoch);
    throw e;
  }
  const step = p.subtasks.find((t) => t.id === s.waiting!.step)!;
  const slotStep = byTool(p, "listings.getSlots")!;
  // Retain the allowed pair even when it comes from an alternative day/home.
  slotStep.inputs.listing_id = input.listing_id;
  s.steps[slotStep.id].output = { listing_id: input.listing_id, slots: [input.slot] };
  step.inputs = { ...input };
  s.steps[step.id] = fresh();
  s.waiting = null;
  refreshDraft(p, s, input.listing_id, input.slot);
  assertEpoch(epoch);
  savePlan(p, s, turn(planId));
  return runPlan(p, s, epoch);
}

function cancelWaiting(s: PlanState, epoch: number): void {
  assertEpoch(epoch);
  if (s.waiting?.input === "confirmation") cancel(s.waiting.confirmation_id);
}
export async function reopenSlots(planId: string, when: When | null, epoch: number): Promise<PlanState> {
  assertEpoch(epoch);
  const { plan: p, state: s } = requiredPlan(planId);
  const slots = byTool(p, "listings.getSlots"),
    proposal = p.subtasks.find((t) => t.waits_for);
  if (!slots || !proposal) throw new Error("Kế hoạch không có bước chọn giờ.");
  const booking = p.subtasks.find((t) => t.needs_confirmation && t.depends_on.includes(proposal.id));
  if (booking && s.steps[booking.id].status === "done") return s;
  if (s.waiting?.input === "confirmation" && s.waiting.step !== booking?.id) {
    const sending = p.subtasks.find((t) => t.id === s.waiting!.step)!;
    cancelWaiting(s, epoch);
    for (const step of p.subtasks.filter((t) => t === sending || sending.depends_on.includes(t.id)))
      s.steps[step.id] = fresh();
  } else cancelWaiting(s, epoch);
  const oldRange = { from: slots.inputs.from as string, to: slots.inputs.to as string };
  if (when) s.request.when = when.from || when.issue ? { ...when } : { ...s.request.when, ...when };
  const range = dateRange(s.request.when, p.now);
  const rangeText = (r: { from: string; to: string }) => (r.from === r.to ? r.from : `${r.from} đến ${r.to}`);
  p.goal = p.goal.replace(rangeText(oldRange), rangeText(range));
  slots.goal = slots.goal.replace(rangeText(oldRange), rangeText(range));
  Object.assign(slots.inputs, range);
  slots.done_when.args = { ...range };
  proposal.waits_for!.preferred_time = s.request.when?.issue ? null : (s.request.when?.time ?? null);
  proposal.waits_for!.auto_fill_when_single = false;
  proposal.inputs = { listing_id: "$user_choice.listing_id", slot: "$user_choice.slot" };
  for (const step of p.subtasks.filter((t) => t === slots || t === proposal || t.depends_on.includes(proposal.id)))
    s.steps[step.id] = fresh();
  s.waiting = null;
  const id = selected(p, s);
  try {
    refreshDraft(p, s, id, null);
  } catch (e) {
    if (e instanceof ListingInactiveError) return replanInactive(planId, epoch);
    throw e;
  }
  assertEpoch(epoch);
  savePlan(p, s, turn(planId));
  return runPlan(p, s, epoch);
}

export async function replanInactive(planId: string, epoch: number): Promise<PlanState> {
  assertEpoch(epoch);
  const { plan: p, state: s } = requiredPlan(planId);
  cancelWaiting(s, epoch);
  s.waiting = null;
  // A commitment is history. An inactive home must never cause it to run again.
  if (p.subtasks.some((step) => step.needs_confirmation && s.steps[step.id].status === "done")) {
    for (const commit of p.subtasks.filter((step) => step.needs_confirmation && s.steps[step.id].status !== "done")) {
      for (const step of p.subtasks.filter((step) => step === commit || commit.depends_on.includes(step.id))) {
        s.steps[step.id].status = "skipped";
        s.steps[step.id].note = "Tin đã ngừng hoạt động. Phần gửi tin đã dừng; lịch hẹn đã xác nhận được giữ nguyên.";
      }
    }
    assertEpoch(epoch);
    savePlan(p, s, turn(planId));
    return s;
  }
  if (s.replans >= p.max_replans) {
    for (const step of p.subtasks.slice(2)) {
      if (s.steps[step.id].status === "done") continue;
      s.steps[step.id].status = "skipped";
      s.steps[step.id].note = "Tin ngừng hoạt động; đã hết số lần tìm lại. Phần đặt lịch đã dừng.";
    }
    assertEpoch(epoch);
    savePlan(p, s, turn(planId));
    return s;
  }
  s.replans++;
  for (const step of p.subtasks.slice(2)) {
    s.steps[step.id] = fresh();
    if (["listings.getSlots", "message.renderTemplate"].some((tool) => step.allowed_tools.includes(tool))) {
      step.inputs.listing_id = `$${byTool(p, "rank.score")!.id}.ranked[0].id`;
    }
    if (step.waits_for) step.inputs = { listing_id: "$user_choice.listing_id", slot: "$user_choice.slot" };
  }
  assertEpoch(epoch);
  savePlan(p, s, turn(planId));
  return runPlan(p, s, epoch);
}

export function closePlan(planId: string, epoch: number): void {
  assertEpoch(epoch);
  const { plan: p, state: s } = requiredPlan(planId);
  cancelWaiting(s, epoch);
  for (const step of Object.values(s.steps)) if (!["done", "skipped"].includes(step.status)) step.status = "skipped";
  s.waiting = null;
  assertEpoch(epoch);
  savePlan(p, s, turn(planId));
}
