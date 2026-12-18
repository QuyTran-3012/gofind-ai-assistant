import { afterEach, describe, expect, test, vi } from "vitest";
import type { AppState } from "../src/lib/http";
import {
  api,
  chatScope,
  refreshAfterFailure,
  replyInScope,
  reportRequestError,
  createRequestGate,
  unsavedReply,
  composingEnter,
  denyText,
  downloadLog,
  localISO,
  money,
  slotLabel,
  repeatedCards,
} from "../src/lib/client";
afterEach(() => vi.unstubAllGlobals());
describe("API trình duyệt", () => {
  test("gửi JSON đúng, không cache và không lưu key", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ configured: true }));
    vi.stubGlobal("fetch", fetch);
    expect(await api("model", "PUT", { key: "test-key-not-real" })).toEqual({ configured: true });
    expect(fetch).toHaveBeenCalledWith(
      "/api/model",
      expect.objectContaining({
        method: "PUT",
        cache: "no-store",
        credentials: "same-origin",
        body: '{"key":"test-key-not-real"}',
      }),
    );
  });
  test("GET không gửi body hoặc Content-Type", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({}));
    vi.stubGlobal("fetch", fetch);
    await api("state");
    expect(fetch.mock.calls[0][1]).toMatchObject({ method: "GET", body: undefined, headers: undefined });
  });
  test.each([400, 403, 409, 500])("HTTP %i hiển thị error đã được server che", async (status) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(Response.json({ error: "URL hoặc tên model không hợp lệ. [đã che khóa]" }, { status })),
      ),
    );
    await expect(api("model", "PUT")).rejects.toThrow("URL hoặc tên model không hợp lệ. [đã che khóa]");
  });
  test.each(["not json", '{"error":123}', '{"detail":"không hiển thị"}', '{"error":""}'])(
    "lỗi thiếu error hợp lệ có thông báo dự phòng: %s",
    async (body) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(() => Promise.resolve(new Response(body, { status: 400 }))),
      );
      await expect(api("model", "PUT")).rejects.toThrow("HTTP 400");
      vi.stubGlobal(
        "fetch",
        vi.fn(() => Promise.resolve(new Response(body, { status: 409 }))),
      );
      await expect(api("model", "PUT")).rejects.toThrow("Dữ liệu vừa thay đổi");
    },
  );
  test("lỗi mạng không hiển thị lỗi fetch hoặc key", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("test-key-not-real")));
    await expect(api("state")).rejects.toThrow("Không kết nối được ứng dụng");
  });
  test("response không phải JSON báo lỗi rõ ràng", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("not json")));
    await expect(api("state")).rejects.toThrow("dữ liệu không hợp lệ");
  });
});
test("Enter ghép dấu và keyCode 229 không gửi; Shift+Enter xuống dòng", () => {
  const event = { key: "Enter", shiftKey: false, nativeEvent: {} };
  expect(composingEnter(event)).toBe(true);
  expect(composingEnter({ ...event, nativeEvent: { isComposing: true } })).toBe(false);
  expect(composingEnter({ ...event, nativeEvent: { keyCode: 229 } })).toBe(false);
  expect(composingEnter({ ...event, shiftKey: true })).toBe(false);
  expect(composingEnter({ ...event, key: "a" })).toBe(false);
});
test("giờ nhập luôn có múi giờ Việt Nam, không phụ thuộc máy", () => {
  expect(localISO("2026-12-17T09:00")).toBe("2026-12-17T09:00:00+07:00");
  expect(localISO("2026-12-17T09:00:30")).toBe("2026-12-17T09:00:30+07:00");
  for (const invalid of [
    "",
    "2026-12-17",
    "2026-12-17T25:00",
    "2026-02-30T09:00",
    "2026-12-17T24:00",
    "2026-12-17T09:00Z",
  ])
    expect(() => localISO(invalid)).toThrow();
  expect(slotLabel("2026-12-17T09:00:00+07:00")).toContain("09:00");
  expect(money(14500000)).toBe("14.500.000 đ/tháng");
});
test("mọi lý do từ chối có lời tiếng Việt", () => {
  expect(Object.keys(denyText)).toHaveLength(8);
  for (const message of Object.values(denyText)) expect(message).toMatch(/[àáạảãâăđêôơư]/);
});
test("xuất đúng file JSON từ response Reset và thu hồi blob URL", () => {
  vi.useFakeTimers();
  const click = vi.fn(),
    remove = vi.fn(),
    append = vi.fn();
  const link = { href: "", download: "", click, remove };
  vi.stubGlobal("document", { createElement: () => link, body: { append } });
  const createObjectURL = vi.fn((_blob: Blob) => "blob:log"),
    revokeObjectURL = vi.fn();
  vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
  downloadLog({ run_id: "run-test" });
  expect(link.download).toBe("gofind-log-run-test.json");
  expect(click).toHaveBeenCalledOnce();
  expect(remove).toHaveBeenCalledOnce();
  expect(createObjectURL.mock.calls[0][0]).toBeInstanceOf(Blob);
  vi.runAllTimers();
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:log");
  vi.useRealTimers();
});

test("Reset lấy khóa ngay dù request cũ đang chờ; finally cũ không mở khóa mới", () => {
  const gate = createRequestGate();
  const old = gate.begin()!;
  expect(gate.begin()).toBeNull();
  gate.invalidate();
  const reset = gate.begin()!;
  expect(old.current()).toBe(false);
  expect(reset.current()).toBe(true);
  old.finish();
  expect(gate.begin()).toBeNull();
  reset.finish();
  expect(gate.begin()).not.toBeNull();
});
test.each(["resolve", "reject"])("Reset bỏ callback của response muộn %s", async (outcome) => {
  const gate = createRequestGate(),
    commit = vi.fn(),
    reportError = vi.fn(),
    setIdle = vi.fn();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const request = gate.begin()!;
  const old = (async () => {
    try {
      await pending;
      if (outcome === "reject") throw new Error("lượt cũ");
      if (request.current()) commit();
    } catch {
      if (request.current()) reportError();
    } finally {
      if (request.current()) {
        request.finish();
        setIdle();
      }
    }
  })();
  gate.invalidate();
  const reset = gate.begin()!;
  release();
  await old;
  expect(commit).not.toHaveBeenCalled();
  expect(reportError).not.toHaveBeenCalled();
  expect(setIdle).not.toHaveBeenCalled();
  expect(reset.current()).toBe(true);
  expect(gate.begin()).toBeNull();
});
const reply = {
  text: "Lựa chọn không hợp lệ.",
  cards: [],
  assumptions: [],
  draft: null,
  question: null,
  quick: [],
  confirmation: null,
  mode: "mock" as const,
};
test("hiển thị reply không được lưu và không lặp reply vừa được lưu", () => {
  const previous = [{ id: "old", turn: 1, role: "assistant" as const, text: reply.text, reply }];
  expect(unsavedReply(previous, previous, reply)).toEqual(reply);
  expect(unsavedReply(previous, [...previous, { ...previous[0], id: "new" }], reply)).toBeNull();
  expect(unsavedReply([], [], reply)).toEqual(reply);
});
test("so sánh reply đã lưu bỏ token để không hiện lặp thẻ", () => {
  const card = {
    id: "card",
    token: "temporary-token",
    params: { action: "book_viewing" as const, listing_id: "listing", slot: "2026-12-19T10:00:00+07:00" },
    listing: { title: "Nhà thử", address_hint: "Đường thử", price_vnd: 9000000 },
    slot_options: [],
  };
  const response = { ...reply, confirmation: card };
  const saved = JSON.parse(
    JSON.stringify(response, (key, value: unknown) => (key === "token" ? undefined : value)),
  ) as typeof response;
  expect(
    unsavedReply([], [{ id: "new", turn: 1, role: "assistant", text: saved.text, reply: saved }], response),
  ).toBeNull();
});

test.each([
  { model: { configured: true, hasKey: true }, messages: [] },
  { model: { configured: false, hasKey: false }, messages: [{ id: "saved-user", text: "tìm nhà" }] },
])("request lỗi vẫn tải trạng thái đã lưu: %j", async (persisted) => {
  const request = createRequestGate().begin()!;
  const read = vi.fn().mockResolvedValue(persisted),
    apply = vi.fn(),
    notice = vi.fn();
  await refreshAfterFailure(request, read, apply);
  reportRequestError("Lỗi request gốc", undefined, notice);
  expect(read).toHaveBeenCalledOnce();
  expect(apply).toHaveBeenCalledWith(persisted);
  expect(notice).toHaveBeenCalledWith("Lỗi request gốc");
});
test("GET state trong nhánh lỗi thất bại vẫn giữ thông báo request gốc", async () => {
  const request = createRequestGate().begin()!,
    apply = vi.fn(),
    inline = vi.fn(),
    notice = vi.fn();
  await expect(
    refreshAfterFailure(
      request,
      async () => {
        throw new Error("GET state lỗi");
      },
      apply,
    ),
  ).resolves.toBeUndefined();
  reportRequestError("Sai URL model", inline, notice);
  expect(apply).not.toHaveBeenCalled();
  expect(inline).toHaveBeenCalledWith("Sai URL model");
  expect(notice).toHaveBeenCalledWith("");
});
test("Reset trong lúc GET phục hồi đang chờ không ghi lại state cũ", async () => {
  const gate = createRequestGate(),
    old = gate.begin()!,
    apply = vi.fn();
  let release!: (value: { old: boolean }) => void;
  const read = new Promise<{ old: boolean }>((resolve) => {
    release = resolve;
  });
  const recovery = refreshAfterFailure(old, () => read, apply);
  gate.invalidate();
  const reset = gate.begin()!;
  release({ old: true });
  await recovery;
  expect(apply).not.toHaveBeenCalled();
  expect(old.current()).toBe(false);
  expect(reset.current()).toBe(true);
});
test("không GET phục hồi khi request đã bị Reset thay thế", async () => {
  const gate = createRequestGate(),
    old = gate.begin()!,
    read = vi.fn(),
    apply = vi.fn();
  gate.invalidate();
  await refreshAfterFailure(old, read, apply);
  expect(read).not.toHaveBeenCalled();
  expect(apply).not.toHaveBeenCalled();
});
test.each([true, undefined, false])("định tuyến lỗi theo việc form còn nhận lỗi: %s", (handled) => {
  const inline = vi.fn(() => handled),
    notice = vi.fn();
  reportRequestError("Không thể kết nối model", inline, notice);
  expect(inline).toHaveBeenCalledWith("Không thể kết nối model");
  expect(notice).toHaveBeenCalledWith(handled === false ? "Không thể kết nối model" : "");
});
test("lỗi khi dialog đã đóng đi tới page notice", () => {
  const notice = vi.fn();
  reportRequestError("Kiểm tra lại URL model", () => false, notice);
  expect(notice).toHaveBeenCalledWith("Kiểm tra lại URL model");
});
test("reply tạm được giới hạn theo phiên, vai và chủ nhà; đổi lại không hồi sinh reply đã bỏ", () => {
  const settings: Parameters<typeof chatScope>[0] = { sessionId: "session-1", role: "renter", ownerId: null };
  const extra = { scope: chatScope(settings), reply };
  expect(replyInScope(extra, chatScope(settings))).toBe(extra);
  const changes: Partial<typeof settings>[] = [
    { sessionId: "session-2" },
    { role: "guest" },
    { role: "owner", ownerId: "owner-1" },
    { ownerId: "owner-2" },
  ];
  for (const patch of changes) {
    const removed = replyInScope(extra, chatScope({ ...settings, ...patch }));
    expect(removed).toBeNull();
    expect(replyInScope(removed, chatScope(settings))).toBeNull();
  }
  const owner = { ...settings, role: "owner" as const, ownerId: "owner-1" };
  expect(replyInScope({ scope: chatScope(owner), reply }, chatScope({ ...owner, ownerId: "owner-2" }))).toBeNull();
});

test("danh sách căn lặp lại y nguyên chỉ vẽ một lần; danh sách đổi thì vẽ lại", () => {
  const say = (id: string, listing: string[]) =>
    ({
      id,
      reply: { cards: listing.map((listing_id) => ({ listing_id })) },
    }) as unknown as AppState["messages"][number];
  const messages = [say("a", ["x", "y"]), say("user", []), say("b", ["x", "y"]), say("c", ["y"]), say("d", ["x", "y"])];
  expect([...repeatedCards(messages)]).toEqual(["b"]);
});
