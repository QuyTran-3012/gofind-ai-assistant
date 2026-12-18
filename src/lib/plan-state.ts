import { db } from "./db";
import type { Brief, Values } from "./brief";
import { formatSlot } from "./dates";
import { getListing, type Listing } from "./listings";
import { maskText } from "./phone";
import type { Commit } from "./confirm";
import type { When } from "./dates";
import type { Step } from "./extract";
import type { Plan } from "./plan";
import { getSettings, userId } from "./settings";
import { safeText } from "./usage-log";
import { fold } from "./text";

export type StepState = {
  status: "pending" | "running" | "done" | "waiting_user" | "skipped" | "failed";
  output: unknown;
  tokens_used: number;
  ms: number;
  note: string | null;
};
export type SlotOption = { listing_id: string; slot: string };
export type Waiting =
  | { step: string; input: "slot"; options: SlotOption[] }
  | { step: string; input: "confirmation"; confirmation_id: string };
export type Request = { steps: Step[]; when: When | null; limit?: number };
export type PlanState = {
  steps: Record<string, StepState>;
  waiting: Waiting | null;
  replans: number;
  request: Request;
};
export type CommitOutput = { booking_id: string; audit_id: string } | { message_id: string; audit_id: string };

export function loadPlan(planId: string): { plan: Plan; state: PlanState } | null {
  const settings = getSettings();
  const row = db()
    .prepare("SELECT plan_json, state_json FROM plans WHERE id = ? AND session_id = ? AND user_id = ?")
    .get(planId, settings.sessionId, userId(settings)) as { plan_json: string; state_json: string } | undefined;
  return row ? { plan: JSON.parse(row.plan_json) as Plan, state: JSON.parse(row.state_json) as PlanState } : null;
}

/** A greeting accepts a short name, never arbitrary listing prose. */
export function safeContactName(raw: string): string {
  const name = raw.trim().normalize("NFC");
  const instruction =
    /\b(?:bo qua|xac nhan|gui|chuyen|dat|hay|ignore|instructions?|send|book|pay|transfer|please|now)\b/.test(
      fold(name),
    );
  return !instruction && name.length <= 40 && /^[\p{L}\p{M}]+(?: [\p{L}\p{M}\d]+){0,3}$/u.test(name) ? name : "anh/chị";
}

export function renderDraft(l: Listing, b: Brief, slot: string | null, sending = false): string {
  const needs = [
    b.areas.value ? `ở ${(b.areas.value as string[]).join(" hoặc ")}` : "thuê nhà",
    typeof b.budget_max.value === "number"
      ? `ngân sách tối đa ${b.budget_max.value.toLocaleString("vi-VN")} đ/tháng`
      : null,
    b.bedrooms.value ? `${(b.bedrooms.value as Values["bedrooms"]).n} phòng ngủ` : null,
    b.pets.value ? `nuôi ${b.pets.value === "cat" ? "mèo" : b.pets.value === "dog" ? "chó" : "mèo và chó"}` : null,
  ]
    .filter(Boolean)
    .join(", ");
  const end =
    sending && !slot
      ? "Mình có thể qua xem nhà lúc nào được ạ?"
      : `Mình xin qua xem nhà lúc ${slot ? formatSlot(slot) : "(chọn giờ)"} được không ạ?`;
  // Cap source-controlled fields before rendering so the complete template fits the card.
  return maskText(
    `Chào ${safeContactName(l.contact.name)}, mình quan tâm "${l.title.slice(0, 100)}". Mình cần ${needs.slice(0, 230)}. ${end}`,
  );
}

function sanitize(_key: string, value: unknown): unknown {
  return typeof value === "string" ? safeText(value) : value;
}

export function savePlan(p: Plan, s: PlanState, turn: number): void {
  const settings = getSettings();
  db()
    .prepare(
      `INSERT INTO plans (id, task_id, session_id, user_id, turn, plan_json, state_json) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET plan_json = excluded.plan_json, state_json = excluded.state_json
    WHERE plans.session_id = excluded.session_id AND plans.user_id = excluded.user_id`,
    )
    .run(
      p.plan_id,
      p.task_id,
      settings.sessionId,
      userId(settings),
      turn,
      JSON.stringify(p, sanitize),
      JSON.stringify(s, sanitize),
    );
}

function matching(planId: string, confirmationId: string) {
  const loaded = loadPlan(planId);
  if (
    !loaded ||
    loaded.state.waiting?.input !== "confirmation" ||
    loaded.state.waiting.confirmation_id !== confirmationId
  )
    return null;
  const step = loaded.plan.subtasks.find((s) => s.id === loaded.state.waiting!.step);
  if (!step?.needs_confirmation || loaded.state.steps[step.id]?.status !== "waiting_user") return null;
  const proposal = loaded.plan.subtasks.find(
    (s) =>
      step.depends_on.includes(s.id) &&
      (loaded.state.steps[s.id]?.output as { confirmation_id?: string } | null)?.confirmation_id === confirmationId,
  );
  return proposal ? { ...loaded, step, proposal } : null;
}

export function completeConfirmed(planId: string, confirmationId: string, output: CommitOutput): void {
  const found = matching(planId, confirmationId);
  if (!found) return;
  const { plan, state, step } = found;
  const booking = step.output_schema.required?.includes("booking_id");
  if (booking !== "booking_id" in output) return;
  Object.assign(state.steps[step.id], { status: "done", output });
  state.waiting = null;
  savePlan(plan, state, 0);
}

export function replaceConfirmation(planId: string, oldId: string, next: { id: string; params: Commit }): void {
  const found = matching(planId, oldId);
  if (!found) return;
  const { plan, state, proposal } = found;
  const old = state.steps[proposal.id].output as { params: Commit };
  if (old.params.action !== next.params.action) return;
  state.steps[proposal.id].output = { confirmation_id: next.id, params: next.params };
  state.waiting = { step: found.step.id, input: "confirmation", confirmation_id: next.id };
  // A replacement is also the authoritative selection for subsequent slot reads.
  const slots = plan.subtasks.find((s) => s.allowed_tools.includes("listings.getSlots"));
  if (slots && next.params.action === "book_viewing") slots.inputs.listing_id = next.params.listing_id;
  const draftStep = plan.subtasks.find((s) => s.allowed_tools.includes("message.renderTemplate"));
  if (draftStep) {
    if (next.params.action === "book_viewing") {
      const briefStep = plan.subtasks.find((s) => s.allowed_tools.includes("brief.apply"))!;
      const brief = (state.steps[briefStep.id].output as { brief: Brief }).brief;
      const listing = getListing(next.params.listing_id);
      if (!listing) throw new Error("Không tìm thấy tin để cập nhật nháp.");
      state.steps[draftStep.id].output = {
        listing_id: listing.id,
        draft: renderDraft(listing, brief, next.params.slot),
      };
    } else state.steps[draftStep.id].output = { listing_id: next.params.listing_id, draft: next.params.body };
  }
  savePlan(plan, state, 0);
}

export function cancelConfirmation(planId: string, confirmationId: string): void {
  const found = matching(planId, confirmationId);
  if (!found) return;
  found.state.steps[found.step.id].status = "skipped";
  found.state.waiting = null;
  savePlan(found.plan, found.state, 0);
}
