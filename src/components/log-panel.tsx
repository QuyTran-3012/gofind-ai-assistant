import { useRequest } from "./use-request";
import type { AppState } from "@/lib/http";
import { api, dateTime, downloadLog, type Run } from "@/lib/client";
import type { EvalLog } from "@/lib/usage-log";
export function LogPanel({ state, busy, run }: { state: AppState; busy: boolean; run: Run }) {
  const { error, execute } = useRequest(run);
  return (
    <>
      <h2>Nhật ký</h2>
      <button
        disabled={busy}
        onClick={() => void execute(() => api<EvalLog>("log"), "Đã xuất nhật ký JSON.", { onSuccess: downloadLog })}
      >
        Xuất JSON
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <p className="muted-text">~ là số ước lượng; token vào đã bao gồm phần cache.</p>
      {(
        [
          ["Theo nhiệm vụ", state.tokens.by_task],
          ["Theo lượt", state.tokens.by_turn],
          ["Theo agent", state.tokens.by_agent],
        ] as const
      ).map(([title, rows]) => (
        <section key={title}>
          <h3>{title}</h3>
          {Object.keys(rows).length === 0 ? (
            <p>Chưa có lần gọi model.</p>
          ) : (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Nhóm</th>
                    <th>Lần gọi</th>
                    <th>Vào</th>
                    <th>Cache</th>
                    <th>Ra</th>
                    <th>Tổng</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(rows).map(([key, r]) => (
                    <tr key={key}>
                      <th scope="row">
                        {key}
                        {r.estimated && " ~"}
                      </th>
                      <td>{r.calls.toLocaleString("vi-VN")}</td>
                      <td>{r.input_tokens.toLocaleString("vi-VN")}</td>
                      <td>{r.cached_input_tokens.toLocaleString("vi-VN")}</td>
                      <td>{r.output_tokens.toLocaleString("vi-VN")}</td>
                      <td>{r.total_tokens.toLocaleString("vi-VN")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ))}
      <h3>Lịch sử thao tác (audit)</h3>
      {state.audit.length === 0 && <p>Chưa có thao tác.</p>}
      {state.audit.map((a) => (
        <details key={a.id}>
          <summary>
            {dateTime(a.at)} · {a.event}
          </summary>
          <pre>{JSON.stringify(a.detail, null, 2)}</pre>
        </details>
      ))}
    </>
  );
}
