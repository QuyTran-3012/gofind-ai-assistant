"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AppState } from "@/lib/http";
import type { Card, Commit } from "@/lib/confirm";
import type { Choice, Reply } from "@/lib/reply";
import type { EvalLog } from "@/lib/usage-log";
import {
  api,
  chatScope,
  createRequestGate,
  refreshAfterFailure,
  replyInScope,
  reportRequestError,
  denyText,
  downloadLog,
  unsavedReply,
  type ConfirmResponse,
  type Run,
  type ScopedReply,
} from "@/lib/client";
import { TopBar } from "@/components/top-bar";
import { Chat } from "@/components/chat";
import { BriefPanel } from "@/components/brief-panel";
import { PlanPanel } from "@/components/plan-panel";
import { LogPanel } from "@/components/log-panel";
import { DataPanel } from "@/components/data-panel";
import { ModelDialog } from "@/components/model-dialog";
const WIDE = "(min-width: 900px)";
const tabs = ["Nhu cầu", "Kế hoạch", "Nhật ký", "Dữ liệu"];
export default function Home() {
  const [state, setState] = useState<AppState | null>(null);
  const [cards, setCards] = useState<Record<string, Card>>({});
  const [extraReply, setExtraReply] = useState<ScopedReply | null>(null);
  const [busy, setBusy] = useState(true);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState("");
  const [notice, setNotice] = useState("Đang tải ứng dụng…");
  const [tab, setTab] = useState(0);
  const [modelOpen, setModelOpen] = useState(false);
  const scope = state ? chatScope(state.settings) : null;
  useEffect(() => {
    // Nới rộng màn hình thì drawer trở lại thành cột và thanh trên, nên đóng lại.
    const wide = window.matchMedia(WIDE);
    const close = () => document.querySelectorAll<HTMLElement>(":popover-open").forEach((el) => el.hidePopover());
    wide.addEventListener("change", close);
    return () => wide.removeEventListener("change", close);
  }, []);
  useEffect(() => {
    setExtraReply((current) => (scope ? replyInScope(current, scope) : null));
  }, [scope]);
  const gate = useRef(createRequestGate());
  const mounted = useRef(false);
  const remember = useCallback((c: Card) => setCards((previous) => ({ ...previous, [c.id]: c })), []);
  const run: Run = useCallback(async (work, success = "Đã cập nhật.", options) => {
    const request = gate.current.begin();
    if (!request) return undefined;
    setBusy(true);
    setNotice("Đang xử lý…");
    try {
      const result = await work();
      if (!request.current()) return undefined;
      const next = await api<AppState>("state");
      if (!request.current()) return undefined;
      // React batches the state and card updates: a card never precedes pending.
      setState(next);
      setNotice(success);
      options?.onSuccess?.(result, next);
      return result;
    } catch (error) {
      if (!request.current()) return undefined;
      const message = error instanceof Error ? error.message : "Chưa thành công. Bạn thử lại nhé.";
      await refreshAfterFailure(request, () => api<AppState>("state"), setState);
      if (!request.current()) return undefined;
      reportRequestError(message, options?.onError, setNotice);
      return undefined;
    } finally {
      if (request.current()) {
        request.finish();
        setBusy(false);
      }
    }
  }, []);
  useEffect(() => {
    if (mounted.current) return;
    mounted.current = true;
    void run(
      async () => {
        const next = await api<AppState>("state");
        const restored: Record<string, Card> = {};
        for (const p of next.pending) {
          const response = await api<ConfirmResponse>("confirm", "POST", { id: p.id, action: "reissue" });
          if ("token" in response.result) restored[response.result.id] = response.result;
        }
        return restored;
      },
      "Đã tải lại dữ liệu và thẻ đang chờ.",
      { onSuccess: setCards },
    );
  }, [run]);
  async function send(
    input: { text: string } | { choice: Choice },
    onError?: (message: string) => void,
  ): Promise<boolean> {
    const before = state?.messages ?? [];
    const originScope = scope ?? "";
    const result = await run(() => api<Reply>("chat", "POST", input), "Đã trả lời.", {
      onError,
      onSuccess(reply, next) {
        if (reply.confirmation) remember(reply.confirmation);
        const extra = unsavedReply(before, next.messages, reply);
        setExtraReply(extra ? { scope: originScope, reply: extra } : null);
      },
    });
    return result !== undefined;
  }
  async function act(
    id: string,
    action: "confirm" | "edit" | "cancel" | "reissue",
    params?: Commit,
    onError?: (message: string) => void,
  ): Promise<boolean> {
    const before = state?.messages ?? [];
    const originScope = scope ?? "";
    const response = await run(
      () =>
        api<ConfirmResponse>("confirm", "POST", { id, action, token: cards[id]?.token, ...(params ? { params } : {}) }),
      action === "confirm"
        ? "✓ Đã xác nhận đúng nội dung trên thẻ."
        : action === "cancel"
          ? "Đã hủy thẻ."
          : "Đã cập nhật thẻ.",
      {
        onError,
        onSuccess(response, next) {
          if ("token" in response.result) remember(response.result);
          if (response.next?.confirmation) remember(response.next.confirmation);
          const extra = response.next ? unsavedReply(before, next.messages, response.next) : null;
          setExtraReply(extra ? { scope: originScope, reply: extra } : null);
          if ("ok" in response.result && !response.result.ok) {
            setNotice("");
            onError?.(denyText[response.result.deny]);
          }
        },
      },
    );
    return response !== undefined && !("ok" in response.result && !response.result.ok);
  }
  async function reset() {
    if (
      resetting ||
      !window.confirm("Reset toàn bộ dữ liệu và xóa key? Nhật ký sẽ được tải xuống trước khi dùng lại dữ liệu mẫu.")
    )
      return;
    gate.current.invalidate();
    const request = gate.current.begin()!;
    setResetting(true);
    setResetError("");
    setBusy(true);
    setNotice("Đang Reset…");
    try {
      const log = await api<EvalLog>("reset", "POST");
      downloadLog(log);
      const next = await api<AppState>("state");
      if (!request.current()) return;
      setState(next);
      setCards({});
      setExtraReply(null);
      setModelOpen(false);
      setNotice("Đang dùng dữ liệu mẫu, chưa có key");
    } catch (error) {
      if (request.current()) {
        setResetError(error instanceof Error ? error.message : "Chưa Reset được. Bạn thử lại nhé.");
        setNotice("");
      }
    } finally {
      if (request.current()) {
        request.finish();
        setResetting(false);
        setBusy(false);
      }
    }
  }
  if (!state)
    return (
      <main className="startup">
        <h1>GoFind</h1>
        <p>{notice}</p>
        <button disabled={busy} onClick={() => void run(() => api<AppState>("state"), "Đã tải ứng dụng.")}>
          Thử tải lại
        </button>
      </main>
    );
  return (
    <>
      <a className="skip-link" href="#chat-input">
        Chuyển đến ô nhập tin nhắn
      </a>
      <TopBar
        sessionChanged={() => {
          setCards({});
          setExtraReply(null);
        }}
        state={state}
        busy={busy}
        run={run}
        resetting={resetting}
        resetError={resetError}
        reset={() => void reset()}
        model={() => setModelOpen(true)}
      />
      <main className="workspace">
        <Chat
          key={`${state.settings.sessionId}-${state.settings.role}-${state.settings.ownerId ?? ""}`}
          state={state}
          announce={!modelOpen}
          extraReply={scope ? (replyInScope(extraReply, scope)?.reply ?? null) : null}
          busy={busy}
          notice={notice}
          cards={cards}
          send={send}
          act={act}
          run={run}
          editBrief={(key) => {
            setTab(0);
            if (!window.matchMedia(WIDE).matches) document.getElementById("side-panel")?.showPopover();
            requestAnimationFrame(() => {
              if (key) {
                document.getElementById(`edit-${key}`)?.click();
                requestAnimationFrame(() =>
                  document.querySelector<HTMLInputElement | HTMLSelectElement>(`#panel-0 #edit-field-${key}`)?.focus(),
                );
              } else document.getElementById("tab-0")?.focus();
            });
          }}
        />
        <aside id="side-panel" className="side-panel" popover="auto" aria-label="Nhu cầu và thông tin hỗ trợ">
          <div className="side-head">
            <div className="drawer-head">
              <strong>Thông tin hỗ trợ</strong>
              <button type="button" popoverTarget="side-panel" popoverTargetAction="hide">
                Đóng
              </button>
            </div>
            <div className="tabs" role="tablist" aria-label="Thông tin hỗ trợ">
              {tabs.map((name, i) => (
                <button
                  role="tab"
                  key={name}
                  id={`tab-${i}`}
                  aria-selected={tab === i}
                  aria-controls={`panel-${i}`}
                  tabIndex={tab === i ? 0 : -1}
                  onClick={() => setTab(i)}
                  onKeyDown={(e) => {
                    let next: number;
                    if (e.key === "ArrowRight") next = (i + 1) % tabs.length;
                    else if (e.key === "ArrowLeft") next = (i + tabs.length - 1) % tabs.length;
                    else if (e.key === "Home") next = 0;
                    else if (e.key === "End") next = tabs.length - 1;
                    else return;
                    e.preventDefault();
                    setTab(next);
                    document.getElementById(`tab-${next}`)?.focus();
                  }}
                >
                  {name}
                </button>
              ))}
            </div>
          </div>
          {tabs.map((name, i) => (
            <div
              className="panel-content"
              role="tabpanel"
              tabIndex={0}
              key={`${state.settings.runId}-${name}`}
              id={`panel-${i}`}
              aria-labelledby={`tab-${i}`}
              hidden={tab !== i}
            >
              {i === 0 ? (
                <BriefPanel
                  key={`${state.settings.sessionId}-${state.settings.role}-${state.settings.ownerId ?? ""}`}
                  brief={state.brief}
                  busy={busy}
                  run={run}
                />
              ) : i === 1 ? (
                <PlanPanel plan={state.plan} />
              ) : i === 2 ? (
                <LogPanel state={state} busy={busy} run={run} />
              ) : (
                <DataPanel busy={busy} run={run} />
              )}
            </div>
          ))}
        </aside>
      </main>
      {modelOpen && <ModelDialog model={state.model} busy={busy} run={run} close={() => setModelOpen(false)} />}
    </>
  );
}
