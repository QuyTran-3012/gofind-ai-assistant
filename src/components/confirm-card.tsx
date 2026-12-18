import { useState } from "react";
import type { Card, Commit } from "@/lib/confirm";
import { money, slotLabel } from "@/lib/client";
export type ConfirmAction = (
  id: string,
  action: "confirm" | "edit" | "cancel" | "reissue",
  params?: Commit,
  onError?: (message: string) => void,
) => Promise<boolean>;
export function ConfirmCard({
  card,
  busy,
  status,
  act,
  recreate,
}: {
  card: Card;
  busy: boolean;
  status?: string;
  act: ConfirmAction;
  recreate: (onError: (message: string) => void) => Promise<boolean>;
}) {
  const [error, setError] = useState("");
  function action(kind: "confirm" | "edit" | "cancel" | "reissue", params?: Commit) {
    setError("");
    return act(card.id, kind, params, setError);
  }
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(card.params.action === "book_viewing" ? card.params.slot : card.params.body);
  if (status)
    return (
      <article className="card muted">
        <p>{status}</p>
        {status.startsWith("✓") && (
          <p>
            {card.listing.title}
            {card.params.action === "book_viewing" && ` · ${slotLabel(card.params.slot)}`}
          </p>
        )}
        {status.includes("hết hiệu lực") && (
          <button
            disabled={busy}
            onClick={() => {
              setError("");
              void recreate(setError);
            }}
          >
            Tạo lại thẻ
          </button>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </article>
    );
  return (
    <article className="confirm-card">
      <span className="badge">! Chờ xác nhận</span>
      <h3>{card.params.action === "book_viewing" ? "Đặt lịch xem nhà" : "Gửi tin nhắn"}</h3>
      <strong>{card.listing.title}</strong>
      <p>
        {card.listing.address_hint} · {money(card.listing.price_vnd)}
      </p>
      <p className="plain">{card.params.action === "book_viewing" ? slotLabel(card.params.slot) : card.params.body}</p>
      {editing && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const saved = await action(
              "edit",
              card.params.action === "book_viewing" ? { ...card.params, slot: value } : { ...card.params, body: value },
            );
            if (saved) setEditing(false);
          }}
        >
          {card.params.action === "book_viewing" ? (
            <label>
              Giờ xem mới
              <select name="viewing-slot" value={value} onChange={(e) => setValue(e.target.value)}>
                {Array.from(new Set([card.params.slot, ...card.slot_options])).map((s) => (
                  <option key={s} value={s}>
                    {slotLabel(s)}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label>
              Nội dung gửi mới
              <textarea
                name="outgoing-message"
                autoComplete="off"
                maxLength={600}
                required
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            </label>
          )}
          <div className="actions">
            <button disabled={busy}>Lưu thay đổi</button>
            <button type="button" disabled={busy} onClick={() => setEditing(false)}>
              Bỏ thay đổi
            </button>
          </div>
        </form>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button className="primary" disabled={busy || editing || !card.token} onClick={() => void action("confirm")}>
          {card.params.action === "book_viewing" ? "Xác nhận đặt lịch" : "Xác nhận gửi tin"}
        </button>
        <button disabled={busy || editing || !card.token} onClick={() => setEditing(true)}>
          Sửa
        </button>
        <button disabled={busy} onClick={() => void action("cancel")}>
          Hủy thẻ
        </button>
        {!card.token && (
          <button disabled={busy} onClick={() => void action("reissue")}>
            Tạo lại thẻ
          </button>
        )}
      </div>
    </article>
  );
}
