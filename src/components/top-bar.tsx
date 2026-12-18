import { useEffect, useState } from "react";
import type { AppState } from "@/lib/http";
import type { Settings } from "@/lib/settings";
import { api, localISO, type Run } from "@/lib/client";
import { useRequest } from "./use-request";

type Props = {
  state: AppState;
  busy: boolean;
  run: Run;
  resetting: boolean;
  resetError: string;
  reset: () => void;
  model: () => void;
  sessionChanged: () => void;
};
export function TopBar({ state, busy, run, resetting, resetError, reset, model, sessionChanged }: Props) {
  const s = state.settings;
  const [role, setRole] = useState(s.role);
  const [owner, setOwner] = useState(s.ownerId ?? "");
  // Real time has no editable snapshot until the user explicitly chooses a time.
  const [now, setNow] = useState(s.clockFixed ? s.now.slice(0, 16) : "");
  const [task, setTask] = useState(s.taskId);
  const roleRequest = useRequest(run),
    clockRequest = useRequest(run),
    taskRequest = useRequest(run),
    sessionRequest = useRequest(run);
  useEffect(() => {
    roleRequest.clearError();
    clockRequest.clearError();
    taskRequest.clearError();
    sessionRequest.clearError();
    setRole(s.role);
    setOwner(s.ownerId ?? "");
    setNow(s.clockFixed ? s.now.slice(0, 16) : "");
    setTask(s.taskId);
    // Only Reset replaces drafts. Ordinary settings updates preserve focus and edits.
  }, [s.runId]);
  return (
    <header className="topbar">
      <div className="brand">
        <strong>GoFind</strong>
        <small>Trợ lý tìm nhà thuê</small>
      </div>
      <button type="button" className="drawer-toggle" popoverTarget="side-panel">
        Nhu cầu
      </button>
      <button type="button" className="drawer-toggle" popoverTarget="topbar-controls">
        Cài đặt
      </button>
      <div id="topbar-controls" className="topbar-controls" popover="auto">
        <div className="drawer-head">
          <strong>Cài đặt</strong>
          <button type="button" popoverTarget="topbar-controls" popoverTargetAction="hide">
            Đóng
          </button>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void roleRequest.execute(
              () => api("settings", "POST", { role, ownerId: role === "owner" ? owner : null }),
              "Đã đổi vai.",
            );
          }}
        >
          <label>
            Vai
            <select
              name="role"
              disabled={busy}
              value={role}
              onChange={(e) => setRole(e.target.value as Settings["role"])}
            >
              <option value="guest">Khách</option>
              <option value="renter">Người thuê</option>
              <option value="owner">Chủ nhà</option>
            </select>
          </label>
          {role === "owner" && (
            <label>
              Chủ nhà
              <select name="owner" required value={owner} disabled={busy} onChange={(e) => setOwner(e.target.value)}>
                <option value="">Chọn chủ nhà</option>
                {state.owners.map((o) => (
                  <option key={o.owner_id} value={o.owner_id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button disabled={busy || (role === "owner" && !owner)}>Đổi vai</button>
          <small>Đang dùng: {s.role === "guest" ? "Khách" : s.role === "renter" ? "Người thuê" : "Chủ nhà"}</small>
          {roleRequest.error && (
            <p className="error" role="alert">
              {roleRequest.error}
            </p>
          )}
        </form>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void clockRequest.execute(() => api("settings", "POST", { now: localISO(now) }), "Đã đặt giờ hệ thống.");
          }}
        >
          <label>
            Giờ hệ thống (UTC+7)
            <input
              name="system-time"
              disabled={busy}
              type="datetime-local"
              required
              value={now}
              onChange={(e) => setNow(e.target.value)}
            />
          </label>
          <div className="actions">
            <button disabled={busy || !now}>Đặt giờ</button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void clockRequest.execute(() => api("settings", "POST", { now: null }), "Đã chuyển về giờ thật.", {
                  onSuccess: () => setNow(""),
                })
              }
            >
              Dùng giờ thật
            </button>
          </div>
          <small>
            {s.clockFixed ? "Đang dùng giờ cố định" : "Đang dùng giờ thật. Chọn ngày giờ nếu muốn cố định."}
          </small>
          {clockRequest.error && (
            <p className="error" role="alert">
              {clockRequest.error}
            </p>
          )}
        </form>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void taskRequest.execute(() => api("settings", "POST", { taskId: task }), "Đã lưu mã nhiệm vụ.");
          }}
        >
          <label>
            Mã nhiệm vụ
            <input
              name="task-id"
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              required
              value={task}
              onChange={(e) => setTask(e.target.value)}
            />
          </label>
          <button disabled={busy}>Lưu mã</button>
          {taskRequest.error && (
            <p className="error" role="alert">
              {taskRequest.error}
            </p>
          )}
        </form>
        <div className="session">
          <div className="actions">
            <button
              disabled={busy}
              onClick={() =>
                void sessionRequest.execute(() => api("session", "POST"), "Đã mở phiên mới.", {
                  onSuccess: sessionChanged,
                })
              }
            >
              Phiên mới
            </button>
            <button disabled={resetting} onClick={reset}>
              {resetting ? "Đang Reset…" : "Reset"}
            </button>
            <button disabled={busy} onClick={model}>
              Model · {state.model.configured ? "Đã cấu hình" : "Chưa cấu hình"}
            </button>
          </div>
          {sessionRequest.error && (
            <p className="error" role="alert">
              {sessionRequest.error}
            </p>
          )}
          {resetError && (
            <p className="error" role="alert">
              {resetError}
            </p>
          )}
        </div>
      </div>
    </header>
  );
}
