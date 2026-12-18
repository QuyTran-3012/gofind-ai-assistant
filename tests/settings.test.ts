import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { db, resetForTest } from "@/lib/db";
import { assertEpoch, rt, StaleEpochError, withTurnLock } from "@/lib/runtime";
import { getSettings, newSession, setSettings, userId } from "@/lib/settings";
import { addKnown, getKnown, getLastShown, setLastShown } from "@/lib/listings";

beforeEach(() => resetForTest());
afterEach(() => vi.useRealTimers());

test("mặc định renter, giờ thật Việt Nam, nhiệm vụ untagged và ID ổn định", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-17T02:00:00Z"));
  const first = getSettings();
  expect(first).toMatchObject({
    role: "renter",
    ownerId: null,
    now: "2026-12-17T09:00:00+07:00",
    clockFixed: false,
    taskId: "untagged",
  });
  expect(first.sessionId).toBeTruthy();
  expect(first.runId).toBeTruthy();
  vi.advanceTimersByTime(60_000);
  expect(getSettings()).toEqual({ ...first, now: "2026-12-17T09:01:00+07:00" });
});

test("đồng hồ cố định đứng yên và null trả về giờ thật", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-17T02:00:00Z"));
  setSettings({ now: "2026-12-17T09:00:00+07:00" });
  vi.advanceTimersByTime(3600_000);
  expect(getSettings()).toMatchObject({ now: "2026-12-17T09:00:00+07:00", clockFixed: true });
  expect(setSettings({ now: null })).toMatchObject({ now: "2026-12-17T10:00:00+07:00", clockFixed: false });
});

test("giờ ISO khác offset được chuẩn hóa về +07:00", () => {
  expect(setSettings({ now: "2026-12-17T23:30:00Z" }).now).toBe("2026-12-18T06:30:00+07:00");
});

test("settings sai không sửa trạng thái, không lưu trường ngoài schema", () => {
  const before = getSettings();
  for (const now of ["bad", "2026-02-30T09:00:00+07:00", "2026-12-17T09:00:00"]) {
    expect(() => setSettings({ now, taskId: "should-not-save" })).toThrow();
  }
  expect(getSettings().taskId).toBe(before.taskId);
  setSettings({ taskId: "T9", key: "test-key-not-real" } as Parameters<typeof setSettings>[0]);
  expect(JSON.stringify(db().prepare("SELECT * FROM kv").all())).not.toContain("test-key-not-real");
});

test("userId phân biệt ba vai và guest đổi ID theo phiên", () => {
  expect(userId(getSettings())).toBe("renter");
  expect(userId(setSettings({ role: "owner", ownerId: "U1" }))).toBe("owner:U1");
  const guest = setSettings({ role: "guest" });
  expect(userId(guest)).toBe(`guest:${guest.sessionId}`);
  newSession();
  expect(userId(getSettings())).not.toBe(userId(guest));
});

test("owner bắt buộc có ownerId từ patch hoặc cài đặt đã lưu", () => {
  const before = getSettings();
  expect(() => setSettings({ role: "owner", taskId: "must-not-save" })).toThrow();
  expect(getSettings()).toMatchObject({ role: "renter", ownerId: null, taskId: before.taskId });
  expect(setSettings({ role: "owner", ownerId: "U1" })).toMatchObject({ role: "owner", ownerId: "U1" });
  expect(() => setSettings({ ownerId: null })).toThrow();
  expect(getSettings().ownerId).toBe("U1");
  setSettings({ role: "renter" });
  expect(setSettings({ role: "owner" })).toMatchObject({ role: "owner", ownerId: "U1" });
});

test("phiên mới giữ brief và tin đã biết của renter cùng dấu phiên vừa hiện", () => {
  const before = getSettings();
  setSettings({ taskId: "T4", now: "2026-12-17T09:00:00+07:00" });
  addKnown("renter", ["L001"]);
  setLastShown("renter", before.sessionId, ["L001"]);
  db().prepare("INSERT INTO brief VALUES (?, ?, ?)").run("renter", "areas", "{}");
  db().prepare("INSERT INTO messages VALUES (?, ?, ?, ?, ?)").run("M1", before.sessionId, 1, "user", "{}");
  newSession();
  const after = getSettings();
  expect(after.sessionId).not.toBe(before.sessionId);
  expect(after.runId).toBe(before.runId);
  expect(after).toMatchObject({ taskId: "T4", clockFixed: true });
  expect(getKnown("renter")).toEqual(new Set(["L001"]));
  expect(getLastShown("renter")!.sessionId).toBe(before.sessionId);
  expect(db().prepare("SELECT * FROM brief").all()).toHaveLength(1);
  expect(db().prepare("SELECT * FROM messages WHERE session_id = ?").all(after.sessionId)).toHaveLength(0);
});

test("phiên mới xóa nhớ tạm của guest, giữ nhớ renter", () => {
  const id = userId(setSettings({ role: "guest" }));
  for (const user of [id, "renter"]) {
    db().prepare("INSERT INTO brief VALUES (?, ?, ?)").run(user, "areas", "{}");
    addKnown(user, ["L001"]);
    setLastShown(user, getSettings().sessionId, ["L001"]);
  }
  newSession();
  expect(db().prepare("SELECT * FROM brief WHERE user_id = ?").all(id)).toHaveLength(0);
  expect(getKnown(id).size).toBe(0);
  expect(getLastShown(id)).toBeNull();
  expect(db().prepare("SELECT * FROM brief WHERE user_id = ?").all("renter")).toHaveLength(1);
  expect(getKnown("renter").size).toBe(1);
});

test("compat reset khi đổi endpoint/model, giữ khi chỉ đổi key", () => {
  const state = rt();
  state.model = { baseUrl: "http://localhost:11434/v1", model: "local-one", key: "test-key-not-real" };
  state.compat = { tokenParam: "max_completion_tokens", jsonMode: false };
  state.model.key = "test-key-not-real-changed";
  expect(rt().compat).toEqual({ tokenParam: "max_completion_tokens", jsonMode: false });
  state.model.model = "local-two";
  expect(rt().compat).toEqual({ tokenParam: "max_tokens", jsonMode: true });
  state.compat.jsonMode = false;
  state.model.baseUrl = "http://localhost:11435/v1";
  expect(rt().compat).toEqual({ tokenParam: "max_tokens", jsonMode: true });
  expect(JSON.stringify(db().prepare("SELECT * FROM kv").all())).not.toContain("test-key-not-real");
});

test("epoch cũ bị từ chối, reset xóa model và hủy request", () => {
  const state = rt();
  const epoch = state.epoch;
  const controller = new AbortController();
  state.inflight.add(controller);
  state.model = { baseUrl: "http://localhost:11434/v1", model: "local", key: "test-key-not-real" };
  expect(() => assertEpoch(epoch)).not.toThrow();
  resetForTest();
  expect(rt().model).toBeNull();
  expect(rt().inflight.size).toBe(0);
  expect(controller.signal.aborted).toBe(true);
  expect(() => assertEpoch(epoch)).toThrow(StaleEpochError);
  expect(db().prepare("SELECT * FROM kv").all()).toHaveLength(0);
});

test("khóa lượt chạy tuần tự và vẫn hoạt động sau lỗi", async () => {
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = withTurnLock(async () => {
    order.push("first");
    await gate;
    throw new Error("failed");
  });
  const second = withTurnLock(async () => {
    order.push("second");
    return 2;
  });
  await Promise.resolve();
  expect(order).toEqual(["first"]);
  const rejected = expect(first).rejects.toThrow("failed");
  release();
  await rejected;
  expect(await second).toBe(2);
  expect(order).toEqual(["first", "second"]);
});
