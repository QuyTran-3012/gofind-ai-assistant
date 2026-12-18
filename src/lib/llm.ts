import { randomUUID } from "node:crypto";
import { listingPhoneRedactor } from "./listings";
import { db } from "./db";
import { assertEpoch, rt } from "./runtime";
import { getSettings } from "./settings";
import { safeText } from "./usage-log";

export type Budget = { total: number; input_left: number; output_left: number; calls_left: number };
export type CallResult =
  | { ok: true; callId: string; text: string; truncated: boolean }
  | {
      ok: false;
      callId: string | null;
      reason: "no_model" | "budget" | "auth" | "rate_limit" | "http" | "timeout" | "network" | "aborted";
    };
type CallRequest = {
  agent: string;
  purpose: string;
  subtaskId: string | null;
  planId: string | null;
  turn: number;
  system: string;
  user: string;
  maxOutput: number;
  timeoutMs: number;
  deadline?: number;
  budget: Budget;
  retryOf?: string;
};

export function setModel(p: { baseUrl: string; model: string; key?: string }): {
  ok: boolean;
  error?: string;
  keyCleared: boolean;
} {
  try {
    const url = new URL(p.baseUrl.trim());
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !p.model.trim()
    )
      throw new Error();
    url.pathname = url.pathname.replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
    const baseUrl = url.toString().replace(/\/+$/, "");
    const old = rt().model;
    const changed = old !== null && old.baseUrl !== baseUrl;
    const key = changed ? (p.key ?? "") : (p.key ?? old?.key ?? "");
    // Do not let a pasted credential migrate into persisted model/host metadata.
    for (const secret of [p.key, old?.key]) {
      if (secret && (baseUrl.includes(secret) || p.model.includes(secret))) throw new Error();
    }
    rt().model = { baseUrl, model: p.model.trim(), key };
    return { ok: true, keyCleared: changed && Boolean(old?.key) };
  } catch {
    return { ok: false, error: "URL hoặc tên model không hợp lệ.", keyCleared: false };
  }
}

export function clearKey(): void {
  if (rt().model) rt().model!.key = "";
}
export function modelStatus(): { configured: boolean; baseUrl: string; model: string; hasKey: boolean } {
  const model = rt().model;
  return {
    configured: model !== null,
    baseUrl: model?.baseUrl ?? "",
    model: model?.model ?? "",
    hasKey: Boolean(model?.key),
  };
}

const estimate = (s: string) => Math.ceil(s.length / 3);
const tokenCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** Only these structured transport errors prove that no connection was made. */
function isConnectError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const detail = error as { code?: unknown; cause?: unknown; errors?: unknown[] };
  if (
    typeof detail.code === "string" &&
    ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"].includes(
      detail.code,
    )
  )
    return true;
  if (Array.isArray(detail.errors) && detail.errors.length > 0) return detail.errors.every(isConnectError);
  return detail.cause !== undefined && isConnectError(detail.cause);
}

export async function callModel(r: CallRequest): Promise<CallResult> {
  const current = rt().model;
  if (!current) return { ok: false, callId: null, reason: "no_model" };
  // Snapshot endpoint/model/key: settings may change while fetch is in flight.
  const config = { ...current };
  const epoch = rt().epoch;
  const deadline = r.deadline ?? performance.now() + r.timeoutMs;
  const redactPhone = listingPhoneRedactor();
  const clean = (s: string) => safeText(safeText(s, config.key, redactPhone));
  const system = clean(r.system),
    user = clean(r.user);
  const inputEstimate = estimate(system + user);
  let retryOf = r.retryOf ?? null;
  let compat = { ...rt().compat };
  let changedToken = false,
    changedJson = false;
  for (;;) {
    const b = r.budget;
    if (
      ![b.total, b.input_left, b.output_left, b.calls_left, r.maxOutput, r.timeoutMs].every(Number.isFinite) ||
      b.total <= 0 ||
      b.input_left + b.output_left < b.total * 0.2 ||
      b.calls_left < 1 ||
      b.input_left < inputEstimate ||
      b.output_left < r.maxOutput ||
      r.maxOutput < 1 ||
      r.timeoutMs <= 0
    ) {
      return { ok: false, callId: null, reason: "budget" };
    }
    if (deadline <= performance.now()) return { ok: false, callId: null, reason: "timeout" };
    const callId = randomUUID();
    const taskId = clean(getSettings().taskId || "untagged");
    db()
      .prepare(
        `INSERT INTO calls (call_id, task_id, turn, plan_id, subtask_id, agent, purpose, model,
      provider_host, status, input_tokens, cached_input_tokens, output_tokens, usage_source, retry_of, latency_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, 0, ?, 'estimated', ?, 0)`,
      )
      .run(
        callId,
        taskId,
        r.turn,
        r.planId === null ? null : clean(r.planId),
        r.subtaskId === null ? null : clean(r.subtaskId),
        clean(r.agent),
        clean(r.purpose),
        clean(config.model),
        clean(new URL(config.baseUrl).host),
        inputEstimate,
        r.maxOutput,
        retryOf === null ? null : clean(retryOf),
      );
    b.calls_left--;
    const controller = new AbortController();
    rt().inflight.add(controller);
    let timedOut = false;
    let responseReceived = false;
    const started = performance.now();
    const timer = setTimeout(
      () => {
        timedOut = true;
        controller.abort();
      },
      Math.max(0, deadline - performance.now()),
    );
    let input = inputEstimate,
      output = 0,
      cached = 0;
    let usageSource: "provider" | "estimated" = "estimated";
    let status: "ok" | "error" | "aborted" = "error";
    let result: CallResult;
    let nextCompat: typeof compat | null = null;
    try {
      const response = await fetch(config.baseUrl + "/chat/completions", {
        method: "POST",
        redirect: "error",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          ...(config.key ? { Authorization: `Bearer ${config.key}` } : {}),
        },
        body: JSON.stringify({
          model: config.model,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          [compat.tokenParam]: r.maxOutput,
          ...(compat.jsonMode ? { response_format: { type: "json_object" } } : {}),
          ...(compat.reasoning === "low" ? { reasoning_effort: "low" } : {}),
        }),
      });
      responseReceived = true;
      const raw = await response.text();
      assertEpoch(epoch);
      if (controller.signal.aborted) throw new Error();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untrusted provider JSON, every field is checked before use
      let data: any = null;
      try {
        data = JSON.parse(raw);
      } catch {
        /* Non-JSON errors are never returned to callers. */
      }
      const usage = data?.usage;
      const content = data?.choices?.[0]?.message?.content;
      output = estimate(typeof content === "string" ? content : response.ok ? raw : "");
      if (tokenCount(usage?.prompt_tokens)) input = usage.prompt_tokens;
      if (tokenCount(usage?.completion_tokens)) output = usage.completion_tokens;
      if (tokenCount(usage?.prompt_tokens_details?.cached_tokens)) cached = usage.prompt_tokens_details.cached_tokens;
      if (tokenCount(usage?.prompt_tokens) && tokenCount(usage?.completion_tokens)) usageSource = "provider";
      if (response.ok && data && Array.isArray(data.choices)) {
        status = "ok";
        const truncated = data.choices[0]?.finish_reason === "length";
        result = {
          ok: true,
          callId,
          text: clean(typeof content === "string" ? content : ""),
          truncated,
        };
        // Bị cắt cụt ở trần output nhỏ thường là model suy luận ngầm: lần gọi sau xin suy luận ít.
        if (truncated && compat.reasoning === undefined) {
          compat = { ...compat, reasoning: "low" };
          if (rt().model?.baseUrl === config.baseUrl && rt().model?.model === config.model) rt().compat = { ...compat };
        }
      } else {
        result = {
          ok: false,
          callId,
          reason:
            response.status === 401 || response.status === 403
              ? "auth"
              : response.status === 429
                ? "rate_limit"
                : "http",
        };
        if (response.status === 400) {
          const error = clean(raw);
          if (!changedToken && error.includes(compat.tokenParam)) {
            changedToken = true;
            nextCompat = {
              ...compat,
              tokenParam: compat.tokenParam === "max_tokens" ? "max_completion_tokens" : "max_tokens",
            };
          } else if (!changedJson && compat.jsonMode && error.includes("response_format")) {
            changedJson = true;
            nextCompat = { ...compat, jsonMode: false };
          } else if (compat.reasoning === "low" && /reasoning/i.test(error)) {
            nextCompat = { ...compat, reasoning: "rejected" };
          }
        }
      }
    } catch (error) {
      const aborted = epoch !== rt().epoch || (controller.signal.aborted && !timedOut);
      status = aborted ? "aborted" : "error";
      result = { ok: false, callId, reason: aborted ? "aborted" : timedOut ? "timeout" : "network" };
      // Unknown failures, timeouts and aborts may follow a successful send.
      // A definite connect failure before any response cannot have used output tokens.
      output = !timedOut && !aborted && !responseReceived && isConnectError(error) ? 0 : r.maxOutput;
    } finally {
      clearTimeout(timer);
      rt().inflight.delete(controller);
      b.input_left -= input;
      b.output_left -= output;
      // UPDATE only, including after Reset: a late result can never resurrect a deleted row.
      db()
        .prepare(
          `UPDATE calls SET status = ?, input_tokens = ?, cached_input_tokens = ?, output_tokens = ?,
        usage_source = ?, latency_ms = ? WHERE call_id = ? AND status = 'pending'`,
        )
        .run(status, input, cached, output, usageSource, Math.round(Math.max(0, performance.now() - started)), callId);
    }
    if (!nextCompat) return result;
    compat = nextCompat;
    if (rt().model?.baseUrl === config.baseUrl && rt().model?.model === config.model) rt().compat = { ...compat };
    retryOf = callId;
  }
}

export async function testConnection(): Promise<{ ok: boolean; message: string }> {
  const result = await callModel({
    agent: "connection",
    purpose: "test_connection",
    subtaskId: null,
    planId: null,
    turn: 0,
    system: "Trả JSON.",
    user: "{}",
    maxOutput: 16,
    timeoutMs: 10000,
    budget: { total: 2500, input_left: 1600, output_left: 900, calls_left: 4 },
  });
  return {
    ok: result.ok,
    message: result.ok ? "Kết nối thành công." : "Không thể kết nối model. Kiểm tra cấu hình và thử lại.",
  };
}
