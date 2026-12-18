import { isDeepStrictEqual } from "node:util";
import { db, tx } from "./db";
import { daysBetween } from "./dates";

export type Key = "areas" | "budget_max" | "budget_min" | "bedrooms" | "pets" | "commute_to" | "min_size";
export type Values = {
  areas: string[];
  budget_max: number;
  budget_min: number;
  bedrooms: { op: "eq" | "gte"; n: number };
  pets: "cat" | "dog" | "both";
  commute_to: { place_id: string | null; label: string };
  min_size: number;
};
export type Op = {
  op: "set" | "replace" | "add" | "clear";
  key: Key;
  value?: Values[Key];
  quote: string;
  inferred: boolean;
};
export type Criterion = {
  key: Key;
  value: Values[Key] | null;
  status: "confirmed" | "inferred" | "missing" | "stale";
  source: { kind: "chat" | "manual"; session: string; turn: number; quote: string } | null;
  updated_at: string | null;
  confirmed_at: string | null;
  conflict: { value: Values[Key]; quote: string } | null;
};
export type Brief = Record<Key, Criterion>;
export type ApplyResult = { brief: Brief; changes: { key: Key; from: unknown; to: unknown }[]; conflicts: Key[] };

const keys: Key[] = ["areas", "budget_max", "budget_min", "bedrooms", "pets", "commute_to", "min_size"];
function emptyCriterion(key: Key): Criterion {
  return { key, value: null, status: "missing", source: null, updated_at: null, confirmed_at: null, conflict: null };
}

function sameValue(key: Key, a: Values[Key] | null, b: Values[Key] | null): boolean {
  if (key === "areas" && Array.isArray(a) && Array.isArray(b)) {
    return isDeepStrictEqual([...new Set(a)].sort(), [...new Set(b)].sort());
  }
  return isDeepStrictEqual(a, b);
}

// Each area may be its own planner operation. Combine sets or replacements of
// the same kind; changing the area operation starts a new group.
function groupedOps(ops: Op[]): Op[] {
  const result: Op[] = [];
  let areaGroup: Op | undefined;
  for (const original of ops) {
    const op = structuredClone(original);
    if (op.op === "add" && op.key !== "areas") throw new Error("Chỉ có thể thêm khu vực.");
    if (op.op !== "clear" && op.value === undefined) throw new Error("Thao tác thiếu giá trị.");
    if (op.key === "areas") {
      if (op.op !== "clear" && (!Array.isArray(op.value) || !op.value.every((v) => typeof v === "string"))) {
        throw new Error("Khu vực phải là danh sách tên.");
      }
      if ((op.op === "set" || op.op === "replace") && areaGroup?.op === op.op) {
        areaGroup.value = [...new Set([...(areaGroup.value as string[]), ...(op.value as string[])])];
        areaGroup.inferred ||= op.inferred;
        areaGroup.quote = op.quote;
        continue;
      }
      areaGroup = op.op === "set" || op.op === "replace" ? op : undefined;
    }
    result.push(op);
  }
  return result;
}

export function applyOps(
  b: Brief,
  ops: Op[],
  ctx: { now: string; session: string; turn: number; kind: "chat" | "manual" },
): ApplyResult {
  const brief = structuredClone(b);
  for (const op of groupedOps(ops)) {
    const previous = brief[op.key];
    const source = { kind: ctx.kind, session: ctx.session, turn: ctx.turn, quote: op.quote };
    if (op.op === "clear") {
      brief[op.key] = { ...emptyCriterion(op.key), source, updated_at: ctx.now };
      continue;
    }
    let value = op.value!;
    if (op.key === "areas") {
      value = [
        ...new Set([
          ...(op.op === "add" && Array.isArray(previous.value) ? previous.value : []),
          ...(value as string[]),
        ]),
      ];
    }
    const same = sameValue(op.key, previous.value, value);
    if (ctx.kind !== "manual" && op.op === "set" && previous.status === "confirmed" && !same) {
      previous.conflict = { value, quote: op.quote };
      previous.updated_at = ctx.now;
      continue;
    }
    // Reusing an approximate statement cannot demote a confirmed or stale fact, renew
    // its confirmation date, or resolve an outstanding disagreement.
    if (
      ctx.kind !== "manual" &&
      op.inferred &&
      same &&
      (previous.status === "confirmed" || previous.status === "stale")
    )
      continue;
    const confirmed = ctx.kind === "manual" || !op.inferred;
    brief[op.key] = {
      key: op.key,
      value,
      status: confirmed ? "confirmed" : "inferred",
      source,
      updated_at: ctx.now,
      confirmed_at: confirmed ? ctx.now : null,
      conflict: null,
    };
  }

  // Check the final pair, not intermediate states of a multi-operation turn.
  const min = brief.budget_min;
  const max = effectiveBudget(brief);
  if (typeof min.value === "number" && max !== null && min.value > max) {
    // Preserve a distinct pending proposal if this criterion already has one.
    min.conflict ??= { value: min.value, quote: min.source?.quote ?? "" };
  } else if (min.conflict && isDeepStrictEqual(min.conflict.value, min.value)) {
    // A self-conflict denotes an invalid interval; changing the maximum or
    // removing it can resolve this without changing the minimum.
    min.conflict = null;
  }

  return {
    brief,
    changes: keys
      .filter((key) => !sameValue(key, b[key].value, brief[key].value))
      .map((key) => ({ key, from: structuredClone(b[key].value), to: structuredClone(brief[key].value) })),
    conflicts: keys.filter((key) => brief[key].conflict !== null),
  };
}

export function loadBrief(userId: string, now: string): Brief {
  const brief = Object.fromEntries(keys.map((key) => [key, emptyCriterion(key)])) as Brief;
  const rows = db().prepare("SELECT key, json FROM brief WHERE user_id = ?").all(userId) as {
    key: string;
    json: string;
  }[];
  for (const row of rows) {
    if (!keys.includes(row.key as Key)) continue;
    const criterion = JSON.parse(row.json) as Criterion;
    if (criterion.status === "confirmed" && criterion.confirmed_at && daysBetween(criterion.confirmed_at, now) > 30) {
      criterion.status = "stale";
    }
    brief[row.key as Key] = criterion;
  }
  return brief;
}

export function saveBrief(userId: string, b: Brief): void {
  tx(() => {
    const save = db().prepare(
      "INSERT INTO brief(user_id, key, json) VALUES (?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET json = excluded.json",
    );
    for (const key of keys) {
      const criterion = b[key];
      // Staleness is a projection at read time, never a persisted state.
      save.run(
        userId,
        key,
        JSON.stringify({ ...criterion, status: criterion.status === "stale" ? "confirmed" : criterion.status }),
      );
    }
  });
}

export function clearBrief(userId: string): void {
  db().prepare("DELETE FROM brief WHERE user_id = ?").run(userId);
}

export function effectiveBudget(b: Brief): number | null {
  const budget = b.budget_max;
  if (typeof budget.value !== "number" || budget.status === "missing") return null;
  return typeof budget.conflict?.value === "number" ? Math.min(budget.value, budget.conflict.value) : budget.value;
}
