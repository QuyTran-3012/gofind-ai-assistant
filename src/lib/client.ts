import type { AppState } from "./http";
import type { Card, Deny } from "./confirm";
import type { Reply } from "./reply";

export type ConfirmResponse = {
  result: Card | { ok: true; ref?: string; audit_id?: string } | { ok: false; deny: Deny };
  next: Reply | null;
};
export type ActionOptions<T> = {
  onSuccess?: (value: T, state: AppState) => void;
  onError?: (message: string) => boolean | void;
};
export type Run = <T>(work: () => Promise<T>, success?: string, options?: ActionOptions<T>) => Promise<T | undefined>;

/** Reset supersedes requests already in flight, including their finally blocks. */
export function createRequestGate() {
  let generation = 0,
    running = false;
  return {
    invalidate() {
      generation++;
      running = false;
    },
    begin() {
      if (running) return null;
      running = true;
      const started = generation;
      return {
        current: () => started === generation,
        finish() {
          if (started === generation) running = false;
        },
      };
    },
  };
}

/** Read the redacted API error field; never expose transport exception details. */
export async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/${path}`, {
      method,
      cache: "no-store",
      credentials: "same-origin",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error("Không kết nối được ứng dụng. Bạn kiểm tra kết nối rồi thử lại.");
  }
  if (!response.ok) {
    // The API boundary already redacts error strings. Render only its error field,
    // never an arbitrary response body or the fetch exception.
    let message: unknown;
    try {
      message = ((await response.json()) as { error?: unknown }).error;
    } catch {
      /* Non-JSON error. */
    }
    throw new Error(
      typeof message === "string" && message.trim()
        ? message
        : response.status === 409
          ? "Dữ liệu vừa thay đổi. Bạn tải lại trạng thái rồi thử lại."
          : `Yêu cầu chưa thành công (HTTP ${response.status}). Bạn kiểm tra dữ liệu và thử lại.`,
    );
  }
  try {
    return (await response.json()) as T;
  } catch {
    throw new Error("Ứng dụng trả dữ liệu không hợp lệ. Bạn thử lại nhé.");
  }
}
const dateTimeFormat = new Intl.DateTimeFormat("vi-VN", {
  dateStyle: "short",
  timeStyle: "medium",
  timeZone: "Asia/Ho_Chi_Minh",
});
export function dateTime(iso: string): string {
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? dateTimeFormat.format(parsed) : iso;
}
export function localISO(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(value)) throw new Error("Bạn chọn đủ ngày và giờ nhé.");
  const iso = `${value.length === 16 ? `${value}:00` : value}+07:00`;
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed) || new Date(parsed + 7 * 3600_000).toISOString().slice(0, 19) !== iso.slice(0, 19))
    throw new Error("Ngày giờ không hợp lệ.");
  return iso;
}
export function composingEnter(event: {
  key: string;
  shiftKey: boolean;
  nativeEvent: { isComposing?: boolean; keyCode?: number };
}): boolean {
  return (
    event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229
  );
}
export const money = (n: number) => `${n.toLocaleString("vi-VN")} đ/tháng`;
export const slotLabel = (s: string) =>
  new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(s));
export function downloadLog(log: { run_id: string }): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(log, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `gofind-log-${log.run_id.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export const denyText: Record<Deny, string> = {
  slot_unavailable: "Khung giờ này không còn trống. Bạn chọn giờ khác nhé.",
  listing_changed: "Tin vừa được sửa. Bạn xem lại rồi tạo thẻ mới.",
  listing_inactive: "Tin này không còn cho thuê.",
  not_renter: "Chỉ vai Người thuê mới đặt lịch được.",
  bad_token: "Thẻ này không còn dùng được. Bạn tạo thẻ mới nhé.",
  not_pending: "Thẻ này không còn dùng được. Bạn tạo thẻ mới nhé.",
  wrong_owner: "Thẻ này không còn dùng được. Bạn tạo thẻ mới nhé.",
  invalid_params: "Thông tin trên thẻ chưa hợp lệ. Bạn kiểm tra lại giờ và nội dung.",
};

/** Saved replies omit tokens. Only newly persisted messages count as this response. */
export function unsavedReply(before: AppState["messages"], after: AppState["messages"], reply: Reply): Reply | null {
  const ids = new Set(before.map((message) => message.id));
  const comparable = (r: Reply) => JSON.stringify(r, (key, value: unknown) => (key === "token" ? undefined : value));
  return after.some(
    (message) => !ids.has(message.id) && message.reply && comparable(message.reply) === comparable(reply),
  )
    ? null
    : reply;
}

/** Messages whose home cards are exactly the ones already drawn by the previous list. */
export function repeatedCards(messages: AppState["messages"]): Set<string> {
  const repeated = new Set<string>();
  let shown = "";
  for (const message of messages) {
    if (!message.reply?.cards.length) continue;
    const cards = JSON.stringify(message.reply.cards);
    if (cards === shown) repeated.add(message.id);
    shown = cards;
  }
  return repeated;
}

/** A failed write may still have persisted data. Recover it without masking the original error. */
export async function refreshAfterFailure<T>(
  request: { current: () => boolean },
  read: () => Promise<T>,
  apply: (state: T) => void,
): Promise<void> {
  if (!request.current()) return;
  try {
    const state = await read();
    if (request.current()) apply(state);
  } catch {
    /* Keep the original request error if recovery also fails. */
  }
}

/** A closed form returns false so its late failure is still visible on the page. */
export function reportRequestError(
  message: string,
  onError: ActionOptions<unknown>["onError"],
  notice: (message: string) => void,
): void {
  const handled = onError?.(message);
  notice(!onError || handled === false ? message : "");
}

export type ScopedReply = { scope: string; reply: Reply };
export function chatScope(settings: Pick<AppState["settings"], "sessionId" | "role" | "ownerId">): string {
  return JSON.stringify([settings.sessionId, settings.role, settings.ownerId]);
}
export function replyInScope(extra: ScopedReply | null, scope: string): ScopedReply | null {
  return extra?.scope === scope ? extra : null;
}
