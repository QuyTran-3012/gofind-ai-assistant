import { z } from "zod";
import { applyOps, loadBrief, type Values } from "./brief";
import { getSettings, userId } from "./settings";
import { defaultListingLimit, type Understanding } from "./extract";
import type { Budget } from "./llm";
import type { Request } from "./plan-state";
import type { When } from "./dates";

export type Schema = {
  type?: string | string[];
  required?: string[];
  properties?: Record<string, Schema>;
  items?: Schema;
  enum?: unknown[];
  const?: unknown;
  maxItems?: number;
  maxLength?: number;
  format?: string;
  additionalProperties?: Schema;
};
export type Subtask = {
  id: string;
  goal: string;
  agent: "planner" | "code";
  allowed_tools: string[];
  inputs: Record<string, unknown>;
  output_schema: Schema;
  depends_on: string[];
  done_when: { check: string; args: Record<string, unknown> };
  budget: { input_tokens: number; output_tokens: number; model_calls: number; timeout_ms: number };
  needs_confirmation: boolean;
  on_failure: { max_retries: number; fallback: string; replan_when: string | null };
  when_empty?: { skip: string[]; ask: string };
  waits_for?: {
    input: "slot";
    options: { listing_id: string; slots: string };
    preferred_time: string | null;
    auto_fill_when_single: boolean;
    when_empty: string;
  };
};
export type Plan = {
  plan_id: string;
  task_id: string;
  goal: string;
  now: string;
  budget: {
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
    model_calls: number;
    near_limit: string;
  };
  parallel_groups: string[][];
  sync_points: { after: string[]; at: string; reason: string }[];
  risks: string[];
  replan_when: string[];
  max_replans: number;
  subtasks: Subtask[];
};

export const plannerTimeoutMs = 60_000;

// Fixed catalogue: only contextual fields are substituted below.
const catalogue: Subtask[] = [
  {
    id: "S0",
    goal: "Đổi tin nhắn thành thao tác trên tiêu chí và danh sách bước",
    agent: "planner",
    allowed_tools: [],
    inputs: {
      message: "$turn.masked_message",
      known_criteria: "$brief.keys",
      pending_question: "$session.pending_question_type",
      shown_count: "$user.last_shown.length",
    },
    output_schema: {
      type: "object",
      required: ["ops", "steps", "unclear"],
      properties: {
        ops: {
          type: "array",
          items: {
            type: "object",
            required: ["op", "key", "quote"],
            properties: {
              op: {
                enum: ["set", "replace", "add", "clear"],
              },
              key: {
                enum: ["areas", "budget_max", "budget_min", "bedrooms", "pets", "commute_to", "min_size"],
              },
              quote: {
                type: "string",
              },
            },
          },
        },
        steps: {
          type: "array",
          items: {
            type: "string",
          },
        },
        unclear: {
          type: "array",
          items: {
            type: "string",
          },
        },
      },
    },
    depends_on: [],
    done_when: {
      check: "schema_valid_and_quotes_in_message",
      args: {},
    },
    budget: {
      input_tokens: 1600,
      output_tokens: 900,
      model_calls: 4,
      timeout_ms: plannerTimeoutMs,
    },
    needs_confirmation: false,
    on_failure: {
      max_retries: 1,
      fallback: "Bỏ thao tác thiếu trích dẫn, dùng phần đã kiểm chứng hoặc luật code và hỏi làm rõ",
      replan_when: null,
    },
  },
  {
    id: "S1",
    goal: "Cập nhật Search Brief từ các thao tác, tiền và ngày do code chuẩn hoá",
    agent: "code",
    allowed_tools: ["brief.apply"],
    inputs: {
      ops: "$S0.ops",
    },
    output_schema: {
      type: "object",
      required: ["brief", "conflicts", "assumptions"],
      properties: {
        brief: {
          type: "object",
        },
        conflicts: {
          type: "array",
          items: {
            type: "object",
          },
        },
        assumptions: {
          type: "array",
          items: {
            type: "string",
          },
        },
      },
    },
    depends_on: ["S0"],
    done_when: {
      check: "every_op_applied_or_in_conflicts",
      args: {},
    },
    budget: {
      input_tokens: 0,
      output_tokens: 0,
      model_calls: 0,
      timeout_ms: 500,
    },
    needs_confirmation: false,
    on_failure: {
      max_retries: 0,
      fallback: "Báo lỗi áp dụng tiêu chí và giữ brief hiện có",
      replan_when: null,
    },
  },
  {
    id: "S2",
    goal: "Lọc tin đang hoạt động khớp brief và gộp tin trùng",
    agent: "code",
    allowed_tools: ["listings.search"],
    inputs: {
      brief: "$S1.brief",
    },
    output_schema: {
      type: "object",
      required: ["matches", "merged", "unknown_pet_count"],
      properties: {
        matches: {
          type: "array",
          items: {
            type: "string",
          },
        },
        merged: {
          type: "object",
        },
        unknown_pet_count: {
          type: "integer",
        },
      },
    },
    depends_on: ["S1"],
    done_when: {
      check: "all_match_hard_filters",
      args: {},
    },
    budget: {
      input_tokens: 0,
      output_tokens: 0,
      model_calls: 0,
      timeout_ms: 1000,
    },
    needs_confirmation: false,
    when_empty: {
      skip: ["S3", "S4", "S5", "S6", "S7", "S8"],
      ask: "Nói rõ chưa có căn khớp, tính số căn khi nới từng tiêu chí và đưa thành nút bấm",
    },
    on_failure: {
      max_retries: 0,
      fallback: "Báo không đọc được dữ liệu tin đăng, giữ nguyên brief",
      replan_when: null,
    },
  },
  {
    id: "S3",
    goal: "Ước tính quãng đường từ mỗi căn khớp tới {place}",
    agent: "code",
    allowed_tools: ["places.resolve", "geo.distance"],
    inputs: {
      listing_ids: "$S2.matches",
      place: "$S1.brief.commute_to",
    },
    output_schema: {
      type: "object",
      required: ["place_id", "distances_km", "estimated"],
      properties: {
        place_id: {
          type: ["string", "null"],
        },
        distances_km: {
          type: "object",
          additionalProperties: {
            type: "number",
          },
        },
        estimated: {
          const: true,
        },
      },
    },
    depends_on: ["S1", "S2"],
    done_when: {
      check: "distance_for_every_listing_or_place_unknown",
      args: {},
    },
    budget: {
      input_tokens: 0,
      output_tokens: 0,
      model_calls: 0,
      timeout_ms: 500,
    },
    needs_confirmation: false,
    on_failure: {
      max_retries: 0,
      fallback: "Báo chưa có dữ liệu địa điểm, xếp hạng không tính quãng đường",
      replan_when: null,
    },
  },
  {
    id: "S4",
    goal: "Chấm điểm, chọn tối đa 3 căn và lập bảng so sánh kèm lý do",
    agent: "code",
    allowed_tools: ["listings.get", "rank.score"],
    inputs: {
      listing_ids: "$S2.matches",
      distances_km: "$S3.distances_km",
      brief: "$S1.brief",
      limit: defaultListingLimit,
    },
    output_schema: {
      type: "object",
      required: ["ranked"],
      properties: {
        ranked: {
          type: "array",
          maxItems: defaultListingLimit,
          items: {
            type: "object",
            required: ["id", "score", "reasons", "stale_price"],
            properties: {
              id: {
                type: "string",
              },
              score: {
                type: "number",
              },
              reasons: {
                type: "array",
                items: {
                  type: "string",
                },
              },
              stale_price: {
                type: "boolean",
              },
            },
          },
        },
      },
    },
    depends_on: ["S1", "S2", "S3"],
    done_when: {
      check: "ranked_count_equals_min_of_limit_and_matches",
      args: {
        limit: defaultListingLimit,
      },
    },
    budget: {
      input_tokens: 0,
      output_tokens: 0,
      model_calls: 0,
      timeout_ms: 500,
    },
    needs_confirmation: false,
    on_failure: {
      max_retries: 0,
      fallback: "Hiện các căn khớp theo giá tăng dần",
      replan_when: null,
    },
  },
  {
    id: "S5",
    goal: "Lấy các khung giờ xem còn trống của căn hạng 1 trong ngày {date}",
    agent: "code",
    allowed_tools: ["listings.getSlots"],
    inputs: {
      listing_id: "$S4.ranked[0].id",
      from: "{date}",
      to: "{date}",
    },
    output_schema: {
      type: "object",
      required: ["listing_id", "slots"],
      properties: {
        listing_id: {
          type: "string",
        },
        slots: {
          type: "array",
          items: {
            type: "string",
            format: "date-time",
          },
        },
      },
    },
    depends_on: ["S4"],
    done_when: {
      check: "all_slots_in_range",
      args: {
        from: "{date}",
        to: "{date}",
      },
    },
    budget: {
      input_tokens: 0,
      output_tokens: 0,
      model_calls: 0,
      timeout_ms: 500,
    },
    needs_confirmation: false,
    on_failure: {
      max_retries: 0,
      fallback: "Báo không đọc được lịch, giữ kết quả so sánh",
      replan_when: "listing_inactive",
    },
  },
  {
    id: "S6",
    goal: "Soạn nháp tin nhắn cho chủ căn hạng 1 theo mẫu, để trống ô giờ xem",
    agent: "code",
    allowed_tools: ["message.renderTemplate"],
    inputs: {
      listing_id: "$S4.ranked[0].id",
      brief: "$S1.brief",
    },
    output_schema: {
      type: "object",
      required: ["listing_id", "draft"],
      properties: {
        listing_id: {
          type: "string",
        },
        draft: {
          type: "string",
          maxLength: 600,
        },
      },
    },
    depends_on: ["S1", "S4"],
    done_when: {
      check: "draft_has_time_slot_and_no_phone",
      args: {},
    },
    budget: {
      input_tokens: 0,
      output_tokens: 0,
      model_calls: 0,
      timeout_ms: 500,
    },
    needs_confirmation: false,
    on_failure: {
      max_retries: 0,
      fallback: "Bỏ nháp và báo chưa soạn được tin nhắn",
      replan_when: null,
    },
  },
  {
    id: "S7",
    goal: "Tạo thẻ xác nhận đặt lịch với đủ tham số",
    agent: "code",
    allowed_tools: ["confirm.propose"],
    inputs: {
      listing_id: "$user_choice.listing_id",
      slot: "$user_choice.slot",
    },
    output_schema: {
      type: "object",
      required: ["confirmation_id", "params"],
      properties: {
        confirmation_id: {
          type: "string",
        },
        params: {
          type: "object",
          required: ["action", "listing_id", "slot"],
          properties: {
            action: {
              const: "book_viewing",
            },
            listing_id: {
              type: "string",
            },
            slot: {
              type: "string",
              format: "date-time",
            },
          },
        },
      },
    },
    depends_on: ["S5"],
    waits_for: {
      input: "slot",
      options: {
        listing_id: "$S5.listing_id",
        slots: "$S5.slots",
      },
      preferred_time: null,
      auto_fill_when_single: true,
      when_empty:
        "Hỏi một câu: ngày khác của căn hạng 1, hoặc đúng ngày đó ở căn hạng 2, 3. Mỗi lựa chọn gồm listing_id và slot; chọn xong thì soạn lại nháp của S6 theo lựa chọn đó",
    },
    done_when: {
      check: "pending_confirmation_matches_params",
      args: {},
    },
    budget: {
      input_tokens: 0,
      output_tokens: 0,
      model_calls: 0,
      timeout_ms: 500,
    },
    needs_confirmation: false,
    on_failure: {
      max_retries: 0,
      fallback: "Nếu giờ vừa hết, tải lại lịch và hỏi giờ khác. Nếu lỗi khác, dừng tạo thẻ và báo lỗi",
      replan_when: "listing_inactive",
    },
  },
  {
    id: "S8",
    goal: "Đặt lịch xem đúng theo thẻ đã xác nhận và ghi audit",
    agent: "code",
    allowed_tools: ["confirm.execute"],
    inputs: {
      confirmation_id: "$S7.confirmation_id",
    },
    output_schema: {
      type: "object",
      required: ["booking_id", "audit_id"],
      properties: {
        booking_id: {
          type: "string",
        },
        audit_id: {
          type: "string",
        },
      },
    },
    depends_on: ["S7"],
    done_when: {
      check: "booking_equals_confirmed_params",
      args: {},
    },
    budget: {
      input_tokens: 0,
      output_tokens: 0,
      model_calls: 0,
      timeout_ms: 1000,
    },
    needs_confirmation: true,
    on_failure: {
      max_retries: 0,
      fallback: "Không đặt, nêu lý do và tạo thẻ mới nếu người dùng muốn",
      replan_when: "listing_inactive",
    },
  },
];

export function newBudget(): Budget {
  return { total: 2500, input_left: 1600, output_left: 900, calls_left: 4 };
}

export function mergeRequest(old: Request, u: Understanding): Understanding {
  return {
    ...u,
    steps: [...new Set([...old.steps, ...u.steps])],
    when: u.when ?? old.when,
    limit: u.limit ?? old.limit,
  };
}

export function dateRange(when: When | null, now: string): { from: string; to: string } {
  const today = new Date(Date.parse(now) + 7 * 3600_000).toISOString().slice(0, 10);
  const valid = !when?.issue && when?.from && z.iso.date().safeParse(when.from).success && when.from >= today;
  const from = valid ? when!.from! : today;
  const to =
    valid && when?.to && z.iso.date().safeParse(when.to).success && when.to >= from
      ? when.to
      : valid
        ? from
        : new Date(Date.parse(`${today}T00:00:00Z`) + 6 * 86400_000).toISOString().slice(0, 10);
  return { from, to };
}

export function buildPlan(
  u: Understanding,
  ctx: { planId: string; taskId: string; now: string; listingId: string | null },
): Plan {
  const limit = u.limit ?? defaultListingLimit;
  const wants = new Set(u.steps);
  const book = wants.has("book_viewing"),
    send = wants.has("send_message");
  const draft = wants.has("draft_message") || wants.has("custom_message") || send;
  const slots = wants.has("slots") || book;
  const actionable = u.steps.some((s) => !["deposit_guide", "out_of_scope", "listing_detail"].includes(s));
  const ids = new Set(["S0", "S1"]);
  if (actionable) ["S2", "S4"].forEach((id) => ids.add(id));
  if (slots) ids.add("S5");
  if (draft) ids.add("S6");
  if (book) ["S7", "S8"].forEach((id) => ids.add(id));
  const { from, to } = dateRange(u.when, ctx.now);
  const settings = getSettings();
  const merged = applyOps(loadBrief(userId(settings), ctx.now), u.ops, {
    now: ctx.now,
    session: settings.sessionId,
    turn: 0,
    kind: "chat",
  }).brief;
  const areas = (merged.areas.value as string[] | null) ?? [];
  const commute = merged.commute_to.value as Values["commute_to"] | null;
  const unknownPlace = u.unclear.find((issue) => issue.unknownPlace)?.unknownPlace;
  const place = unknownPlace ?? commute?.label ?? "địa điểm đã chọn";
  const distance = wants.has("distance") || commute !== null;
  if (actionable && distance) ids.add("S3");
  const subtasks = structuredClone(catalogue.filter((s) => ids.has(s.id)));
  for (const s of subtasks) {
    if (s.id === "S0" && u.source === "rules") {
      s.agent = "code";
      Object.assign(s.budget, { input_tokens: 0, output_tokens: 0, model_calls: 0 });
    }
    if (s.id === "S3") {
      s.goal = s.goal.replace("{place}", place);
      if (unknownPlace) s.inputs.place = null;
    }
    if (s.id === "S4") {
      s.goal = `Chấm điểm, chọn tối đa ${limit} căn và lập bảng so sánh kèm lý do`;
      s.inputs.limit = limit;
      s.output_schema.properties!.ranked.maxItems = limit;
      s.done_when.args.limit = limit;
      if (!distance) delete s.inputs.distances_km;
    }
    if (s.id === "S5") {
      s.goal = s.goal.replace("{date}", from === to ? from : `${from} đến ${to}`);
      Object.assign(s.inputs, { from, to });
      s.done_when.args = { from, to };
    }
    if (s.waits_for) {
      s.waits_for.preferred_time = u.when?.issue ? null : (u.when?.time ?? null);
      if (u.when?.issue) s.waits_for.auto_fill_when_single = false;
    }
    if (ctx.listingId && ["S5", "S6"].includes(s.id)) s.inputs.listing_id = ctx.listingId;
  }
  if (send) {
    const proposal = structuredClone(catalogue[7]);
    proposal.id = "send-card";
    proposal.goal = "Tạo thẻ xác nhận gửi tin nhắn cho chủ nhà";
    proposal.inputs = { listing_id: "$S6.listing_id", body: "$S6.draft" };
    proposal.depends_on = ["S6"];
    delete proposal.waits_for;
    proposal.on_failure.replan_when = "listing_inactive";
    proposal.output_schema.properties!.params = {
      type: "object",
      required: ["action", "listing_id", "body"],
      properties: {
        action: { const: "send_message" },
        listing_id: { type: "string" },
        body: { type: "string", maxLength: 600 },
      },
    };
    const commit = structuredClone(catalogue[8]);
    commit.id = "send-commit";
    commit.goal = "Gửi tin nhắn đúng theo thẻ đã xác nhận và ghi audit";
    commit.inputs = { confirmation_id: "$send-card.confirmation_id" };
    commit.depends_on = ["send-card"];
    commit.done_when.check = "message_equals_confirmed_params";
    commit.output_schema = {
      type: "object",
      required: ["message_id", "audit_id"],
      properties: {
        message_id: { type: "string" },
        audit_id: { type: "string" },
      },
    };
    subtasks.push(proposal, commit);
  }
  const names = new Map(subtasks.map((s, i) => [s.id, `S${i}`]));
  const remap = (value: unknown): unknown => {
    if (typeof value === "string")
      return value.replace(/\$(S\d+|send-card)(?=[.[])/g, (_, id: string) => `$${names.get(id) ?? id}`);
    if (Array.isArray(value)) return value.map(remap);
    if (value && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, remap(v)]));
    return value;
  };
  for (const s of subtasks) {
    s.depends_on = s.depends_on.filter((id) => names.has(id)).map((id) => names.get(id)!);
    s.inputs = remap(s.inputs) as Subtask["inputs"];
    if (s.waits_for) s.waits_for = remap(s.waits_for) as NonNullable<Subtask["waits_for"]>;
    if (s.when_empty)
      s.when_empty.skip = subtasks.filter((t) => !["S0", "S1", "S2"].includes(t.id)).map((t) => names.get(t.id)!);
    s.id = names.get(s.id)!;
  }
  const parallel = slots && draft ? [[names.get("S5")!, names.get("S6")!]] : [];
  const input = subtasks.reduce((n, s) => n + s.budget.input_tokens, 0);
  const output = subtasks.reduce((n, s) => n + s.budget.output_tokens, 0);
  const goal = [
    actionable
      ? `Tìm ${limit} căn thuê tốt nhất${areas.length ? ` ở ${areas.join(" hoặc ")}` : ""}`
      : "Cập nhật nhu cầu tìm nhà",
    distance ? `so sánh quãng đường tới ${place}` : null,
    book ? `đặt lịch xem căn tốt nhất ngày ${from === to ? from : `${from} đến ${to}`}` : null,
    draft && !send ? "soạn nháp tin nhắn cho chủ nhà" : null,
    send ? "gửi tin nhắn cho chủ nhà sau khi xác nhận" : null,
  ]
    .filter(Boolean)
    .join(", ")
    .replace(/, ([^,]+)$/, " và $1");
  // The catalogue goal uses a comma before booking and 'và' before drafting.
  return {
    plan_id: ctx.planId,
    task_id: ctx.taskId,
    goal,
    now: ctx.now,
    budget: {
      input_tokens: input,
      output_tokens: output,
      total_tokens: input + output,
      model_calls: subtasks.reduce((n, s) => n + s.budget.model_calls, 0),
      near_limit: "Còn dưới 20% hoặc không đủ cho lần gọi kế thì không gọi model nữa, dùng luật code và mẫu câu",
    },
    parallel_groups: parallel,
    sync_points: parallel.map((after) => ({
      after,
      at: "reply",
      reason: "Câu trả lời cần cả khung giờ và nháp tin nhắn",
    })),
    risks: [
      "Căn hạng 1 hết lịch trong ngày đã chọn",
      "Giá của căn hạng 1 đã cũ hơn 30 ngày",
      "Model trả JSON sai hoặc bị cắt vì dùng nhiều token suy luận",
    ],
    replan_when: ["listing_inactive", "criteria_changed"],
    max_replans: 2,
    subtasks,
  };
}

const nonnegative = z.number().int().nonnegative();
const subtaskShape = z.object({
  id: z.string().regex(/^S\d+$/),
  goal: z.string().min(1),
  agent: z.enum(["planner", "code"]),
  allowed_tools: z.array(z.string()),
  inputs: z.record(z.string(), z.unknown()),
  output_schema: z.object({ type: z.literal("object") }).passthrough(),
  depends_on: z.array(z.string()),
  done_when: z.object({ check: z.string(), args: z.record(z.string(), z.unknown()) }),
  budget: z.object({
    input_tokens: nonnegative,
    output_tokens: nonnegative,
    model_calls: nonnegative,
    timeout_ms: nonnegative,
  }),
  needs_confirmation: z.boolean(),
  on_failure: z.object({ max_retries: nonnegative, fallback: z.string(), replan_when: z.string().nullable() }),
});
const planShape = z.object({
  plan_id: z.string().min(1),
  task_id: z.string().min(1),
  goal: z.string().min(1),
  now: z.iso.datetime({ offset: true }),
  budget: z.object({
    input_tokens: nonnegative,
    output_tokens: nonnegative,
    total_tokens: nonnegative,
    model_calls: nonnegative,
    near_limit: z.string(),
  }),
  parallel_groups: z.array(z.array(z.string())),
  sync_points: z.array(z.object({ after: z.array(z.string()), at: z.string(), reason: z.string() })),
  risks: z.array(z.string()),
  replan_when: z.array(z.string()),
  max_replans: nonnegative,
  subtasks: z.array(subtaskShape).min(1),
});

export function validatePlan(p: Plan): string[] {
  const parsed = planShape.safeParse(p);
  if (!parsed.success) return parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
  const errors: string[] = [],
    byId = new Map(p.subtasks.map((s) => [s.id, s]));
  if (byId.size !== p.subtasks.length) errors.push("Mã bước trùng nhau");
  const ancestors = (id: string, visiting = new Set<string>()): Set<string> => {
    if (visiting.has(id)) {
      errors.push("Kế hoạch có vòng lặp");
      return new Set();
    }
    const next = new Set(visiting).add(id),
      result = new Set<string>();
    for (const dep of byId.get(id)?.depends_on ?? []) {
      if (!byId.has(dep)) errors.push(`Thiếu bước ${dep}`);
      result.add(dep);
      for (const parent of ancestors(dep, next)) result.add(parent);
    }
    return result;
  };
  for (const s of p.subtasks) {
    const deps = ancestors(s.id);
    const references = JSON.stringify([s.inputs, s.waits_for, s.done_when.args]).matchAll(/\$(S\d+)(?=[.[])/g);
    for (const [, id] of references) if (!deps.has(id)) errors.push(`${s.id} tham chiếu ${id} không thuộc phụ thuộc`);
  }
  for (const field of ["input_tokens", "output_tokens", "model_calls"] as const) {
    if (p.subtasks.reduce((n, s) => n + s.budget[field], 0) !== p.budget[field])
      errors.push(`Tổng ngân sách ${field} lệch`);
  }
  if (p.budget.total_tokens !== p.budget.input_tokens + p.budget.output_tokens) errors.push("Tổng token lệch");
  for (const ids of [...p.parallel_groups, ...p.sync_points.map((s) => s.after)]) {
    if (ids.some((id) => !byId.has(id))) errors.push("Nhóm song song tham chiếu bước không có");
  }
  return [...new Set(errors)];
}
