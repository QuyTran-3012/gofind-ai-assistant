import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db, tx } from "./db";
import { invalidatePending } from "./confirm";
import { listingPhoneRedactor } from "./listings";
import { safeText } from "./usage-log";

export type Settings = {
  role: "guest" | "renter" | "owner";
  ownerId: string | null;
  now: string;
  clockFixed: boolean;
  taskId: string;
  sessionId: string;
  runId: string;
};

const patchSchema = z.object({
  role: z.enum(["guest", "renter", "owner"]).optional(),
  ownerId: z.string().min(1).nullable().optional(),
  now: z.iso.datetime({ offset: true }).nullable().optional(),
  taskId: z.string().trim().min(1).optional(),
});
type SettingsPatch = {
  role?: Settings["role"];
  ownerId?: string | null;
  now?: string | null;
  taskId?: string;
};

function vietnamTime(date: Date): string {
  return new Date(date.getTime() + 7 * 3600_000)
    .toISOString()
    .replace(/\.000Z$/, "Z")
    .replace(/Z$/, "+07:00");
}

function save(settings: Settings): void {
  db()
    .prepare("INSERT INTO kv (key, json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json")
    .run("settings", JSON.stringify(settings));
}

export function getSettings(): Settings {
  const row = db().prepare("SELECT json FROM kv WHERE key = ?").get("settings") as { json: string } | undefined;
  if (row) {
    const settings = JSON.parse(row.json) as Settings;
    if (!settings.clockFixed) settings.now = vietnamTime(new Date());
    return settings;
  }
  const settings: Settings = {
    role: "renter",
    ownerId: null,
    now: vietnamTime(new Date()),
    clockFixed: false,
    taskId: "untagged",
    sessionId: randomUUID(),
    runId: randomUUID(),
  };
  save(settings);
  return settings;
}

export function setSettings(p: SettingsPatch): Settings {
  const result = patchSchema.safeParse(p);
  if (!result.success) throw new Error("Cài đặt không hợp lệ.");
  const patch = result.data;
  const before = getSettings();
  const settings = { ...before };
  if (patch.role !== undefined) settings.role = patch.role;
  if (patch.ownerId !== undefined) settings.ownerId = patch.ownerId;
  if (settings.role === "owner" && !settings.ownerId?.trim()) {
    throw new Error("Vai chủ nhà yêu cầu chọn chủ tin.");
  }
  if (patch.taskId !== undefined) settings.taskId = safeText(patch.taskId, undefined, listingPhoneRedactor());
  if (patch.now !== undefined) {
    settings.clockFixed = patch.now !== null;
    settings.now = vietnamTime(patch.now === null ? new Date() : new Date(patch.now));
  }
  tx(() => {
    const roleChanged = settings.role !== before.role || userId(settings) !== userId(before);
    const clockChanged =
      settings.clockFixed !== before.clockFixed || (settings.clockFixed && settings.now !== before.now);
    if (roleChanged || clockChanged) invalidatePending(roleChanged ? "role_changed" : "clock_changed");
    save(settings);
  });
  return settings;
}

export function newSession(): void {
  // The old session's messages/plans remain history, and last_shown keeps its
  // session tag so a later ordinal reference can ask for clarification.
  const settings = getSettings();
  tx(() => {
    invalidatePending("new_session");
    if (settings.role === "guest") {
      const id = userId(settings);
      db().prepare("DELETE FROM brief WHERE user_id = ?").run(id);
      db().prepare("DELETE FROM known_listings WHERE user_id = ?").run(id);
      db().prepare("DELETE FROM last_shown WHERE user_id = ?").run(id);
    }
    save({ ...settings, sessionId: randomUUID() });
  });
}

export function userId(s: Settings): string {
  if (s.role === "renter") return "renter";
  if (s.role === "guest") return `guest:${s.sessionId}`;
  return `owner:${s.ownerId}`;
}
