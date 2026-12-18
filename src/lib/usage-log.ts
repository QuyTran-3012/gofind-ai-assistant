import { db } from "./db";
import { listingPhoneRedactor } from "./listings";
import { maskText } from "./phone";
import { rt } from "./runtime";
import { getSettings } from "./settings";

import type { PlanState, StepState } from "./plan-state";
type ExportPlan = {
  plan_id: string;
  task_id: string;
  subtasks: { id: string; budget: { input_tokens: number; output_tokens: number } }[];
  [key: string]: unknown;
};
export type CallLog = {
  call_id: string;
  task_id: string;
  turn: number;
  plan_id: string | null;
  subtask_id: string | null;
  agent: string;
  purpose: string;
  model: string;
  provider_host: string;
  status: "pending" | "ok" | "error" | "unknown" | "aborted";
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  usage_source: "provider" | "estimated";
  retry_of: string | null;
  latency_ms: number;
};
type TaskLog = {
  task_id: string;
  duration_ms: number;
  plan: ExportPlan | null;
  previous_plans: ExportPlan[];
  subtasks: { id: string; status: StepState["status"]; tokens_used: number; token_budget: number }[];
  calls: CallLog[];
  totals: { calls: number; input_tokens: number; output_tokens: number; total_tokens: number };
};
export type EvalLog = { run_id: string; model: string; provider_host: string; tasks: TaskLog[] };

/** Use before persistence and before returning any provider-controlled text. */
export function safeText(text: string, key = rt().model?.key ?? "", redactPhone?: (text: string) => string): string {
  const withoutKey = key ? text.split(key).join("[đã che khóa]") : text;
  return maskText(redactPhone ? redactPhone(withoutKey) : withoutKey);
}

export function recoverPending(): void {
  // Estimates were persisted before sending; no request text or credentials are needed.
  db()
    .prepare(
      `UPDATE calls SET status = 'unknown', usage_source = 'estimated',
    input_tokens = COALESCE(input_tokens, 0), cached_input_tokens = COALESCE(cached_input_tokens, 0),
    output_tokens = COALESCE(output_tokens, 0), latency_ms = ROUND(MAX(COALESCE(latency_ms, 0), 0))
    WHERE status = 'pending'`,
    )
    .run();
}

export function exportLog(): EvalLog {
  const settings = getSettings();
  const calls = db().prepare("SELECT * FROM calls ORDER BY rowid").all() as CallLog[];
  const plans = db().prepare("SELECT task_id, plan_json, state_json FROM plans ORDER BY rowid").all() as {
    task_id: string;
    plan_json: string;
    state_json: string;
  }[];
  const tasks = new Map<string, TaskLog>();
  const savedPlans = new Map<string, Set<string>>();
  function task(id: string): TaskLog {
    if (!tasks.has(id))
      tasks.set(id, {
        task_id: id,
        duration_ms: 0,
        plan: null,
        previous_plans: [],
        subtasks: [],
        calls: [],
        totals: { calls: 0, input_tokens: 0, output_tokens: 0, total_tokens: 0 },
      });
    return tasks.get(id)!;
  }
  for (const row of plans) {
    const plan = JSON.parse(row.plan_json) as ExportPlan;
    const state = JSON.parse(row.state_json) as PlanState;
    const id = row.task_id || "untagged";
    const t = task(id);
    if (t.plan) t.previous_plans.push(t.plan);
    t.plan = plan;
    t.subtasks = plan.subtasks.map((step) => ({
      id: step.id,
      status: state.steps[step.id]?.status ?? "pending",
      tokens_used: state.steps[step.id]?.tokens_used ?? 0,
      token_budget: step.budget.input_tokens + step.budget.output_tokens,
    }));
    // Step timers measure processing, including S0; never use wall-clock age of a plan.
    t.duration_ms += Object.values(state.steps).reduce((sum, step) => sum + step.ms, 0);
    if (!savedPlans.has(id)) savedPlans.set(id, new Set());
    savedPlans.get(id)!.add(plan.plan_id);
  }
  for (const call of calls) {
    call.latency_ms = Math.round(Math.max(0, call.latency_ms ?? 0));
    const t = task(call.task_id || "untagged");
    t.calls.push(call);
    t.totals.calls++;
    t.totals.input_tokens += call.input_tokens ?? 0;
    t.totals.output_tokens += call.output_tokens ?? 0;
    t.totals.total_tokens = t.totals.input_tokens + t.totals.output_tokens;
    if (!call.plan_id || !savedPlans.get(t.task_id)?.has(call.plan_id)) t.duration_ms += call.latency_ms ?? 0;
  }
  for (const t of tasks.values()) t.duration_ms = Math.round(Math.max(0, t.duration_ms));
  const model = rt().model;
  const result: EvalLog = {
    run_id: settings.runId,
    model: model?.model ?? calls.at(-1)?.model ?? "",
    provider_host: model ? new URL(model.baseUrl).host : (calls.at(-1)?.provider_host ?? ""),
    tasks: [...tasks.values()],
  };
  // A final defensive pass covers user-supplied task IDs and plan fields too.
  const redactPhone = listingPhoneRedactor();
  function sanitize(value: unknown): unknown {
    if (typeof value === "string") return safeText(value, undefined, redactPhone);
    if (Array.isArray(value)) return value.map(sanitize);
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [safeText(k, undefined, redactPhone), sanitize(v)]),
      );
    return value;
  }
  return sanitize(result) as EvalLog;
}
