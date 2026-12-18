import { z } from "zod";
import { applyOps, clearBrief, loadBrief, saveBrief, type Brief, type Key, type Op } from "./brief";
import { listPending, type Commit } from "./confirm";
import { db } from "./db";
import { listOwners } from "./listings";
import { modelStatus } from "./llm";
import { maskText } from "./phone";
import { loadPlan, type PlanState } from "./plan-state";
import type { Plan } from "./plan";
import type { Reply } from "./reply";
import { assertEpoch, rt, StaleEpochError, withTurnLock } from "./runtime";
import { getSettings, userId, type Settings } from "./settings";
import type { CallLog } from "./usage-log";

export type TokenSum = {
  calls: number;
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  estimated: boolean;
};
export type AppState = {
  settings: Settings;
  model: ReturnType<typeof modelStatus>;
  owners: { owner_id: string; name: string }[];
  messages: { id: string; turn: number; role: "user" | "assistant"; text: string; reply: Reply | null }[];
  brief: Brief;
  plan: { plan: Plan; state: PlanState } | null;
  pending: { id: string; params: Commit }[];
  audit: { id: string; at: string; event: string; detail: unknown }[];
  tokens: { by_task: Record<string, TokenSum>; by_turn: Record<string, TokenSum>; by_agent: Record<string, TokenSum> };
};

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

// Parse authorities without accepting credentials, paths, wildcard suffixes or
// URL's normalization of alternate numeric IP spellings.
function localHost(host: string): boolean {
  const match = /^(localhost|127\.0\.0\.1)(?::(\d{1,5}))?$/i.exec(host);
  return Boolean(match && (!match[2] || Number(match[2]) <= 65535));
}
function allowed(req: Request): boolean {
  if (!localHost(req.headers.get("host") ?? "")) return false;
  const origin = req.headers.get("origin");
  return (
    origin === null ||
    (/^https?:\/\/(localhost|127\.0\.0\.1)(?::\d{1,5})?$/i.test(origin) &&
      localHost(origin.replace(/^https?:\/\//i, "")))
  );
}

function redact(value: unknown, secrets: string[], phones: boolean): unknown {
  const clean = (s: string) => {
    for (const secret of secrets) if (secret) s = s.split(secret).join("[đã che khóa]");
    return phones ? maskText(s) : s;
  };
  if (typeof value === "string") return clean(value);
  if (Array.isArray(value)) return value.map((v) => redact(v, secrets, phones));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [clean(k), redact(v, secrets, phones)]));
  return value;
}

export function route(handler: (req: Request) => Promise<unknown>): (req: Request) => Promise<Response> {
  return async (req) => {
    const epoch = rt().epoch,
      key = rt().model?.key ?? "";
    try {
      if (!allowed(req)) throw new HttpError(403, "Chỉ chấp nhận yêu cầu từ localhost hoặc 127.0.0.1.");
      const result = await handler(req);
      // Reset is the only request allowed to change the epoch it started with.
      if (!(req.method === "POST" && new URL(req.url).pathname === "/api/reset")) assertEpoch(epoch);
      const secrets = [key, rt().model?.key ?? ""];
      const clean = redact(result, secrets, true);
      // Sole phone exception: the listing service has already checked this exact
      // listing's owner. Never restore any other raw field, even for owners.
      if (
        req.method === "GET" &&
        result &&
        typeof result === "object" &&
        /^\/api\/listings\/[^/]+$/.test(new URL(req.url).pathname)
      ) {
        const s = getSettings();
        const listing = result as { id?: string; contact?: { owner_id: string; phone: string } };
        if (
          s.role === "owner" &&
          s.ownerId !== null &&
          listing.contact?.owner_id === s.ownerId &&
          decodeURIComponent(new URL(req.url).pathname.split("/").at(-1)!) === listing.id
        ) {
          (clean as typeof listing).contact!.phone = redact(listing.contact.phone, secrets, false) as string;
        }
      }
      return Response.json(clean, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      const status = error instanceof HttpError ? error.status : error instanceof StaleEpochError ? 409 : 500;
      const message =
        error instanceof HttpError || error instanceof StaleEpochError
          ? error.message
          : "Không thể xử lý yêu cầu. Vui lòng thử lại.";
      return Response.json(
        { error: redact(message, [key, rt().model?.key ?? ""], true) },
        { status, headers: { "Cache-Control": "no-store" } },
      );
    }
  };
}

/** Bound the actual stream, not just the caller-controlled Content-Length. */
export async function body<T>(req: Request, schema: z.ZodType<T>, limit = 64 * 1024, keepKey = false): Promise<T> {
  const epoch = rt().epoch;
  const key = rt().model?.key ?? "";
  const reader = req.body?.getReader();
  if (!reader) throw new HttpError(400, "Thiếu nội dung JSON.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      assertEpoch(epoch);
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) {
        void reader.cancel();
        throw new HttpError(413, "Nội dung vượt quá dung lượng cho phép.");
      }
      chunks.push(part.value);
    }
    let value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    // Prevent credentials pasted into any persisted field, including dataset text.
    if (!keepKey) value = redact(value, [key, rt().model?.key ?? ""], false);
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new HttpError(400, "Nội dung yêu cầu không hợp lệ. Vui lòng kiểm tra các trường.");
    return parsed.data;
  } catch (error) {
    if (error instanceof HttpError || error instanceof StaleEpochError) throw error;
    throw new HttpError(400, "Nội dung JSON không hợp lệ.");
  } finally {
    reader.releaseLock();
  }
}

export function write<T>(fn: () => T | Promise<T>): Promise<T> {
  return withTurnLock(async () => fn());
}

const text = z.string().trim().min(1);
const keys = ["areas", "budget_max", "budget_min", "bedrooms", "pets", "commute_to", "min_size"] as const;
export const keySchema = z.enum(keys);
const values = {
  areas: z.array(text).min(1),
  budget_max: z.number().int().positive(),
  budget_min: z.number().int().positive(),
  bedrooms: z.strictObject({ op: z.enum(["eq", "gte"]), n: z.number().int().nonnegative() }),
  pets: z.enum(["cat", "dog", "both"]),
  commute_to: z.strictObject({ place_id: text.nullable(), label: text }),
  min_size: z.number().positive(),
};
export const briefSchema = z.strictObject({ key: keySchema, value: z.unknown() }).superRefine((p, ctx) => {
  if (!values[p.key].safeParse(p.value).success) ctx.addIssue({ code: "custom", message: "Tiêu chí không hợp lệ." });
});
const opSchema = z
  .strictObject({ op: z.enum(["set", "replace", "add", "clear"]), key: keySchema, value: z.unknown().optional() })
  .superRefine((p, ctx) => {
    if ((p.op === "add" && p.key !== "areas") || (p.op !== "clear" && !values[p.key].safeParse(p.value).success))
      ctx.addIssue({ code: "custom", message: "Thao tác không hợp lệ." });
  });
export const choiceSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("slot"), plan_id: text, listing_id: text, slot: z.iso.datetime({ offset: true }) }),
  z.strictObject({ type: z.literal("brief"), ops: z.array(opSchema).min(1).max(20) }),
  z.strictObject({
    type: z.literal("pick"),
    listing_id: text,
    step: z.enum(["listing_detail", "book_viewing", "draft_message", "send_message"]),
  }),
  z.strictObject({ type: z.literal("send_draft"), plan_id: text }),
  z.strictObject({ type: z.literal("recreate"), confirmation_id: text }),
]);
export const chatSchema = z.union([z.strictObject({ text: text.max(2000) }), z.strictObject({ choice: choiceSchema })]);
export const commitSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("book_viewing"), listing_id: text, slot: z.iso.datetime({ offset: true }) }),
  z.strictObject({ action: z.literal("send_message"), listing_id: text, body: text.max(600) }),
]);
export const confirmSchema = z
  .strictObject({
    id: text,
    token: text.optional(),
    action: z.enum(["confirm", "edit", "cancel", "reissue"]),
    params: commitSchema.optional(),
  })
  .superRefine((p, ctx) => {
    if (((p.action === "confirm" || p.action === "edit") && !p.token) || (p.action === "edit" && !p.params))
      ctx.addIssue({ code: "custom", message: "Thiếu token hoặc tham số thẻ." });
  });
export const settingsSchema = z.strictObject({
  role: z.enum(["guest", "renter", "owner"]).optional(),
  ownerId: text.nullable().optional(),
  now: z.iso.datetime({ offset: true }).nullable().optional(),
  taskId: text.optional(),
});
export const modelSchema = z.strictObject({ baseUrl: text, model: text, key: z.string().optional() });
export const datasetSchema = z.strictObject({
  mode: z.enum(["append", "replace"]),
  data: z.strictObject({
    listings: z.array(z.unknown()),
    places: z.array(z.unknown()).optional(),
  }),
});

export function changeBrief(key?: Key, value?: unknown, remove = false): Brief {
  const s = getSettings(),
    uid = userId(s);
  if (!key) clearBrief(uid);
  else {
    const op = { op: remove ? "clear" : "replace", key, value, quote: "Sửa tiêu chí", inferred: false } as Op;
    const b = applyOps(loadBrief(uid, s.now), [op], {
      now: s.now,
      session: s.sessionId,
      turn: 0,
      kind: "manual",
    }).brief;
    // Persist only masked text, even when the caller is the owner.
    saveBrief(uid, redact(b, [rt().model?.key ?? ""], true) as Brief);
  }
  return loadBrief(uid, s.now);
}

export function appState(): AppState {
  const settings = getSettings();
  const rows = db()
    .prepare("SELECT id, turn, role, json FROM messages WHERE session_id = ? ORDER BY rowid")
    .all(settings.sessionId) as { id: string; turn: number; role: "user" | "assistant"; json: string }[];
  const messages = rows.map((row) => {
    const saved = JSON.parse(row.json) as { text: string } | Reply;
    const reply =
      row.role === "assistant"
        ? (JSON.parse(JSON.stringify(saved, (key, v: unknown) => (key === "token" ? undefined : v))) as Reply)
        : null;
    return { id: row.id, turn: row.turn, role: row.role, text: saved.text, reply };
  });
  const latest = db()
    .prepare("SELECT id FROM plans WHERE session_id = ? AND user_id = ? ORDER BY rowid DESC LIMIT 1")
    .get(settings.sessionId, userId(settings)) as { id: string } | undefined;
  const audit = (
    db().prepare("SELECT id, at, event, json FROM audit ORDER BY rowid").all() as {
      id: string;
      at: string;
      event: string;
      json: string;
    }[]
  ).map((row) => ({ id: row.id, at: row.at, event: row.event, detail: JSON.parse(row.json) }));
  const tokens: AppState["tokens"] = {
    by_task: Object.create(null),
    by_turn: Object.create(null),
    by_agent: Object.create(null),
  };
  for (const c of db().prepare("SELECT * FROM calls ORDER BY rowid").all() as CallLog[]) {
    for (const [group, key] of [
      [tokens.by_task, c.task_id || "untagged"],
      [tokens.by_turn, String(c.turn)],
      [tokens.by_agent, c.agent],
    ] as const) {
      const sum = (group[key] ??= {
        calls: 0,
        input_tokens: 0,
        cached_input_tokens: 0,
        output_tokens: 0,
        total_tokens: 0,
        estimated: false,
      });
      sum.calls++;
      sum.input_tokens += c.input_tokens ?? 0;
      sum.cached_input_tokens += c.cached_input_tokens ?? 0;
      sum.output_tokens += c.output_tokens ?? 0;
      sum.total_tokens = sum.input_tokens + sum.output_tokens;
      sum.estimated ||= c.usage_source !== "provider";
    }
  }
  return {
    settings,
    model: modelStatus(),
    owners: listOwners(),
    messages,
    brief: loadBrief(userId(settings), settings.now),
    plan: latest ? loadPlan(latest.id) : null,
    pending: listPending(),
    audit,
    tokens,
  };
}
