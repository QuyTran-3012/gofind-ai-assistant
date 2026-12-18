import { useEffect, useRef, useState } from "react";
import type { AppState } from "@/lib/http";
import { api, type Run } from "@/lib/client";
import { useRequest } from "./use-request";
export function ModelDialog({
  model,
  busy,
  run,
  close,
}: {
  model: AppState["model"];
  busy: boolean;
  run: Run;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const key = useRef<HTMLInputElement>(null),
    urlField = useRef<HTMLInputElement>(null),
    nameField = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState(model.baseUrl);
  const [name, setName] = useState(model.model);
  const [feedback, setFeedback] = useState("");
  const { error, execute } = useRequest(run);
  useEffect(() => {
    const d = dialog.current!;
    if (!d.open) d.showModal();
  }, []);
  function focusError(message: string) {
    if (!dialog.current?.open) return false;
    const field = /key|khóa|401|403/i.test(message) ? key : /url|địa chỉ|kết nối/i.test(message) ? urlField : nameField;
    // Inputs become enabled when run's finally block clears busy.
    requestAnimationFrame(() => field.current?.focus());
    return true;
  }
  async function save(test: boolean) {
    setFeedback("");
    await execute(
      async () => {
        const secret = key.current?.value ?? "";
        if (key.current) key.current.value = "";
        const result = await api<{ ok?: boolean; error?: string; message?: string }>(
          test ? "model/test" : "model",
          test ? "POST" : "PUT",
          { baseUrl: url, model: name, ...(secret ? { key: secret } : {}) },
        );
        if (result.ok === false)
          throw new Error(
            result.error || result.message || "Chưa kết nối được model. Bạn kiểm tra URL, tên model và key.",
          );
        return result;
      },
      "",
      {
        onSuccess: () => setFeedback(test ? "✓ Kết nối thành công." : "✓ Đã lưu cấu hình."),
        onError: focusError,
      },
    );
  }
  return (
    <dialog ref={dialog} aria-labelledby="model-title" onClose={close}>
      <h2 id="model-title">Cấu hình Model</h2>
      <p>{model.hasKey ? "✓ Server đang giữ key và không hiển thị lại." : "Chưa có key trên server."}</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save(false);
        }}
      >
        <label>
          Base URL
          <input
            ref={urlField}
            name="model-url"
            autoComplete="off"
            spellCheck={false}
            required
            type="url"
            value={url}
            disabled={busy}
            onChange={(e) => setUrl(e.target.value)}
          />
        </label>
        <small>Model cục bộ: http://host.docker.internal:11434/v1</small>
        <label>
          Tên model
          <input
            ref={nameField}
            name="model-name"
            autoComplete="off"
            spellCheck={false}
            required
            value={name}
            disabled={busy}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          API key (để trống nếu muốn giữ key cũ)
          <input name="model-key" ref={key} type="password" autoComplete="off" spellCheck={false} disabled={busy} />
        </label>
        <small>Key chỉ được giữ trong bộ nhớ của server, sẽ mất khi Reset hoặc khởi động lại.</small>
        <div className="actions">
          <button className="primary" disabled={busy}>
            Lưu cấu hình
          </button>
          <button type="button" disabled={busy || !url || !name} onClick={() => void save(true)}>
            Kiểm tra kết nối
          </button>
          <button
            type="button"
            disabled={busy || !model.hasKey}
            onClick={() => {
              if (window.confirm("Xóa key đang giữ trên server?")) {
                if (key.current) key.current.value = "";
                setFeedback("");
                void execute(() => api("model", "DELETE"), "", {
                  onSuccess: () => setFeedback("✓ Đã xóa key."),
                  onError: focusError,
                });
              }
            }}
          >
            Xóa key
          </button>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </form>
      <p aria-live="polite">{busy ? "Đang xử lý…" : feedback}</p>
      <button onClick={() => dialog.current?.close()}>Đóng</button>
    </dialog>
  );
}
