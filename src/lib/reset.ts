import { db, tx } from "./db";
import { loadSample } from "./listings";
import { rt } from "./runtime";
import { clearTurnCache } from "./turn";
import { exportLog, type EvalLog } from "./usage-log";

/** Reset deliberately bypasses the turn lock; no await may split this sequence. */
export function resetAll(): EvalLog {
  const runtime = rt();
  runtime.epoch++;
  for (const controller of runtime.inflight) controller.abort();
  db()
    .prepare(
      `UPDATE calls SET status = 'aborted', usage_source = 'estimated',
    input_tokens = COALESCE(input_tokens, 0), cached_input_tokens = 0,
    output_tokens = COALESCE(output_tokens, 0), latency_ms = ROUND(MAX(COALESCE(latency_ms, 0), 0))
    WHERE status = 'pending'`,
    )
    .run();
  const log = exportLog();
  tx(() => {
    const tables = db()
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as { name: string }[];
    for (const { name } of tables) db().exec(`DELETE FROM "${name.replaceAll('"', '""')}"`);
    loadSample();
  });
  runtime.inflight.clear();
  runtime.model = null;
  runtime.compat = { tokenParam: "max_tokens", jsonMode: true };
  clearTurnCache();
  return log;
}
