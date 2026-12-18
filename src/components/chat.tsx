import { useEffect, useRef, useState } from "react";
import type { AppState } from "@/lib/http";
import type { Card } from "@/lib/confirm";
import type { Choice, Reply } from "@/lib/reply";
import type { Key } from "@/lib/brief";
import { composingEnter, repeatedCards, type Run } from "@/lib/client";
import { ListingCard } from "./listing-card";
import { ConfirmCard, type ConfirmAction } from "./confirm-card";
type Send = (input: { text: string } | { choice: Choice }, onError?: (message: string) => void) => Promise<boolean>;
function QuickButtons({
  quick,
  busy,
  stale,
  send,
}: {
  quick: Reply["quick"];
  busy: boolean;
  stale: boolean;
  send: Send;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const [error, setError] = useState("");
  return (
    <div>
      <div className={stale ? "actions stale" : "actions"}>
        {quick.map((q, i) => (
          <button
            key={i}
            disabled={busy || stale}
            aria-pressed={selected === i}
            onClick={() => {
              setSelected(i);
              setError("");
              void send({ choice: q.choice }, setError);
            }}
          >
            {q.label}
          </button>
        ))}
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
export function Chat({
  state,
  extraReply,
  announce,
  busy,
  notice,
  cards,
  send,
  act,
  run,
  editBrief,
}: {
  state: AppState;
  extraReply: Reply | null;
  announce: boolean;
  busy: boolean;
  notice: string;
  cards: Record<string, Card>;
  send: Send;
  act: ConfirmAction;
  run: Run;
  editBrief: (key?: Key) => void;
}) {
  const [error, setError] = useState("");
  const messages = extraReply
    ? [
        ...state.messages,
        { id: "unsaved-reply", turn: 0, role: "assistant" as const, text: extraReply.text, reply: extraReply },
      ]
    : state.messages;
  const [text, setText] = useState("");
  // Shown at once while the server works, so the user sees their message land before the reply comes.
  const [sending, setSending] = useState<{ text: string; base: number } | null>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [messages.length, sending]);
  const pending = new Set(state.pending.map((c) => c.id));
  function status(id: string): string | undefined {
    if (pending.has(id)) return undefined;
    const event = [...state.audit].reverse().find((a) => {
      const d = a.detail as { id?: string } | null;
      return (
        d?.id === id &&
        ["confirmation_executed", "confirmation_edited", "confirmation_cancelled", "confirmation_invalidated"].includes(
          a.event,
        )
      );
    });
    if (event?.event === "confirmation_executed")
      return `✓ ${(event.detail as { params?: { action?: string } }).params?.action === "send_message" ? "Đã gửi tin" : "Đã đặt lịch"} · Mã ${(event.detail as { ref: string }).ref}`;
    if (event?.event === "confirmation_edited") return "– Đã thay bằng thẻ mới";
    if (event?.event === "confirmation_cancelled") return "– Đã hủy";
    return "– Đã hết hiệu lực";
  }
  const displayed = new Set<string>();
  const repeated = repeatedCards(messages);
  const latestChoices = messages.findLast((m) => m.reply?.quick.length)?.id;
  async function submit() {
    if (!text.trim() || busy) return;
    const sent = text;
    setError("");
    // Clear at once, like the message bubble; on failure put the text back unless the user typed something new.
    setText("");
    setSending({ text: sent, base: state.messages.length });
    let ok = false;
    try {
      ok = await send({ text: sent }, setError);
    } finally {
      setSending(null);
      if (!ok) setText((current) => (current === "" ? sent : current));
    }
  }
  return (
    <section className="chat" aria-labelledby="chat-heading">
      <div className="chat-top">
        <div className="chat-heading">
          <h1 id="chat-heading">Tìm một nơi để về</h1>
          <p>Nói điều bạn cần. Mình sẽ tìm nhà và chuẩn bị bước tiếp theo.</p>
        </div>
        {!state.model.configured && <div className="mode-banner">Chế độ mock: chưa có model</div>}
      </div>
      <div
        className="messages"
        role="log"
        aria-label="Hội thoại"
        tabIndex={0}
        aria-live={announce ? "polite" : "off"}
        aria-relevant="additions text"
        aria-busy={busy}
      >
        {messages.length === 0 && <p className="empty">Bạn muốn thuê nhà ở đâu, với ngân sách bao nhiêu?</p>}
        {messages.map((m) => {
          const r = m.reply;
          const c = r?.confirmation;
          const show = c && !displayed.has(c.id);
          if (c) displayed.add(c.id);
          return (
            <article className={`message ${m.role}`} key={m.id}>
              <small>{m.role === "user" ? "Bạn" : "GoFind"}</small>
              <p className="plain">{m.text}</p>
              {r && (
                <>
                  {repeated.has(m.id) ? (
                    <p>Danh sách căn giữ nguyên như ở trên.</p>
                  ) : (
                    <div className="listing-stack">
                      {r.cards.map((c) => (
                        <ListingCard key={c.listing_id} card={c} busy={busy} run={run} />
                      ))}
                    </div>
                  )}
                  {r.assumptions.map((a, i) => (
                    <p key={i} className="assumption">
                      ? Giả định: {a.text}{" "}
                      <button
                        disabled={busy}
                        onClick={() =>
                          a.key ? editBrief(a.key) : document.querySelector<HTMLElement>(".composer textarea")?.focus()
                        }
                      >
                        {a.key ? "Sửa" : "Sửa trong chat"}
                      </button>
                    </p>
                  ))}
                  {r.draft && (
                    <div className="draft">
                      <strong>Nháp, chưa gửi</strong>
                      <p className="plain">{r.draft}</p>
                    </div>
                  )}
                  {r.question && (
                    <p>
                      <strong>{r.question}</strong>
                    </p>
                  )}
                  <QuickButtons quick={r.quick} busy={busy} stale={m.id !== latestChoices} send={send} />
                  {show && (
                    <ConfirmCard
                      key={(cards[c.id] ?? c).id}
                      card={cards[c.id] ?? c}
                      busy={busy}
                      status={status(c.id)}
                      act={act}
                      recreate={(onError) => send({ choice: { type: "recreate", confirmation_id: c.id } }, onError)}
                    />
                  )}
                </>
              )}
            </article>
          );
        })}
        {sending && state.messages.length <= sending.base && (
          <article className="message user">
            <small>Bạn</small>
            <p className="plain">{sending.text}</p>
          </article>
        )}
        {Object.values(cards)
          .filter((c) => !displayed.has(c.id))
          .map((c) => (
            <ConfirmCard
              key={c.id}
              card={c}
              busy={busy}
              status={status(c.id)}
              act={act}
              recreate={(onError) => send({ choice: { type: "recreate", confirmation_id: c.id } }, onError)}
            />
          ))}
        <p className="feedback">{busy ? "Đang xử lý…" : notice}</p>
        <div ref={end} />
      </div>
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label htmlFor="chat-input" className="sr-only">
          Tin nhắn của bạn
        </label>
        <div className="composer-row">
          <textarea
            name="message"
            autoComplete="off"
            id="chat-input"
            rows={1}
            placeholder="Phòng ở Quận 3 dưới 6 triệu…"
            maxLength={2000}
            required
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (composingEnter(e)) {
                e.preventDefault();
                void submit();
              }
            }}
          />
          <button className="primary" disabled={busy || !text.trim()}>
            Gửi
          </button>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <small>Enter để gửi · Shift+Enter xuống dòng</small>
      </form>
    </section>
  );
}
