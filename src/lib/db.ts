import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { loadSample, pruneLegacyKnown } from "./listings";
import { resetRuntimeForTest } from "./runtime";
import { recoverPending } from "./usage-log";

const globalStore = globalThis as typeof globalThis & {
  __gofindDatabase?: DatabaseSync;
  __gofindTransactionDepth?: number;
};

export function db(): DatabaseSync {
  if (globalStore.__gofindDatabase) return globalStore.__gofindDatabase;
  const directory = process.env.DATA_DIR ?? ".data";
  if (directory !== ":memory:") mkdirSync(directory, { recursive: true });
  const database = new DatabaseSync(directory === ":memory:" ? ":memory:" : join(directory, "app.db"));
  try {
    database.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS listings (id TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS places (id TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS brief (user_id TEXT, key TEXT, json TEXT NOT NULL, PRIMARY KEY(user_id, key));
      CREATE TABLE IF NOT EXISTS known_listings (user_id TEXT, listing_id TEXT, PRIMARY KEY(user_id, listing_id));
      CREATE TABLE IF NOT EXISTS last_shown (user_id TEXT PRIMARY KEY, session_id TEXT, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, session_id TEXT, turn INTEGER, role TEXT, json TEXT);
      CREATE TABLE IF NOT EXISTS plans (
        id TEXT PRIMARY KEY, task_id TEXT, session_id TEXT, user_id TEXT, turn INTEGER, plan_json TEXT, state_json TEXT
      );
      CREATE TABLE IF NOT EXISTS confirmations (
        id TEXT PRIMARY KEY, action TEXT, params_json TEXT, snapshot_hash TEXT, token_hash TEXT,
        session_id TEXT, user_id TEXT, plan_id TEXT, status TEXT, created_at TEXT
      );
      CREATE TABLE IF NOT EXISTS bookings (
        id TEXT PRIMARY KEY, listing_id TEXT, slot TEXT, user_id TEXT, confirmation_id TEXT, UNIQUE(listing_id, slot)
      );
      CREATE TABLE IF NOT EXISTS sent_messages (
        id TEXT PRIMARY KEY, listing_id TEXT, body TEXT, user_id TEXT, confirmation_id TEXT
      );
      CREATE TABLE IF NOT EXISTS audit (id TEXT PRIMARY KEY, at TEXT, event TEXT, json TEXT);
      CREATE TABLE IF NOT EXISTS calls (
        call_id TEXT PRIMARY KEY, task_id TEXT, turn INTEGER, plan_id TEXT, subtask_id TEXT, agent TEXT,
        purpose TEXT, model TEXT, provider_host TEXT, status TEXT, input_tokens INTEGER,
        cached_input_tokens INTEGER, output_tokens INTEGER, usage_source TEXT, retry_of TEXT, latency_ms REAL
      );
    `);
  } catch (error) {
    database.close();
    throw error;
  }
  globalStore.__gofindDatabase = database;
  try {
    recoverPending();
    const version = database.prepare("PRAGMA user_version").get() as { user_version: number };
    if (version.user_version === 0)
      tx(() => {
        // Record initialization separately from table contents: a deliberately
        // empty import must remain empty after reopening the database.
        if (!database.prepare("SELECT 1 FROM listings LIMIT 1").get()) loadSample();
        database.exec("PRAGMA user_version = 2");
      });
    if (version.user_version === 1)
      tx(() => {
        pruneLegacyKnown();
        database.exec("PRAGMA user_version = 2");
      });
    return database;
  } catch (error) {
    delete globalStore.__gofindDatabase;
    database.close();
    throw error;
  }
}

/** Synchronous SQLite transaction; callbacks must finish before returning. */
export function tx<T>(fn: () => T): T {
  const database = db();
  // Track depth on globalThis as well, so reloaded modules share the same stack.
  // DatabaseSync.isTransaction requires Node 22.16; this also works on 22.13.
  const depth = globalStore.__gofindTransactionDepth ?? 0;
  const savepoint = `gofind_tx_${depth}`;
  database.exec(depth === 0 ? "BEGIN IMMEDIATE" : `SAVEPOINT ${savepoint}`);
  globalStore.__gofindTransactionDepth = depth + 1;
  try {
    const result = fn();
    if (result && typeof (result as { then?: unknown }).then === "function") {
      throw new Error("Transaction yêu cầu hàm đồng bộ.");
    }
    database.exec(depth === 0 ? "COMMIT" : `RELEASE SAVEPOINT ${savepoint}`);
    return result;
  } catch (error) {
    if (depth === 0) database.exec("ROLLBACK");
    else {
      database.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      database.exec(`RELEASE SAVEPOINT ${savepoint}`);
    }
    throw error;
  } finally {
    globalStore.__gofindTransactionDepth = depth;
  }
}

export function resetForTest(): void {
  resetRuntimeForTest();
  tx(() => {
    // Schema names only: unmasked listing JSON is read exclusively in listings.ts.
    const tables = db()
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as { name: string }[];
    for (const { name } of tables) db().exec(`DELETE FROM "${name.replaceAll('"', '""')}"`);
  });
  loadSample();
}
