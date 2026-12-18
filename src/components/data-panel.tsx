import { useState, useRef } from "react";
import type { ImportReport } from "@/lib/listings";
import { useRequest } from "./use-request";
import { api, type Run } from "@/lib/client";
export function DataPanel({ busy, run }: { busy: boolean; run: Run }) {
  const { error, execute } = useRequest(run);
  const [mode, setMode] = useState("append");
  const [report, setReport] = useState<ImportReport | null>(null);
  const file = useRef<HTMLInputElement>(null);
  return (
    <>
      <h2>Dữ liệu</h2>
      <p>Nạp file JSON chứa mảng listings và places (nếu có). Tối đa 5 MB.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const selected = file.current?.files?.[0];
          if (!selected) return;
          if (
            mode === "replace" &&
            !window.confirm("Xóa dữ liệu hiện tại rồi nạp file mới? Các thẻ đang chờ sẽ hết hiệu lực.")
          )
            return;
          setReport(null);
          void execute(
            async () => {
              if (selected.size > 5 * 1024 * 1024) throw new Error("File vượt quá 5 MB.");
              let data: unknown;
              try {
                data = JSON.parse(await selected.text());
              } catch {
                throw new Error("File không phải JSON hợp lệ. Bạn kiểm tra file nhé.");
              }
              return api<ImportReport>("dataset", "POST", { mode, data });
            },
            "Đã nạp dữ liệu. Bạn xem kết quả bên dưới nhé.",
            { onSuccess: setReport },
          );
        }}
      >
        <label>
          Chế độ nạp
          <select name="import-mode" value={mode} onChange={(e) => setMode(e.target.value)} disabled={busy}>
            <option value="append">Nạp thêm (trùng mã thì ghi đè)</option>
            <option value="replace">Xóa hết rồi nạp</option>
          </select>
        </label>
        <label>
          File dữ liệu JSON
          <input name="dataset" ref={file} required type="file" accept=".json,application/json" disabled={busy} />
        </label>
        <button className="primary" disabled={busy}>
          Nạp dữ liệu
        </button>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </form>
      {report && (
        <section>
          <h3>Kết quả nạp</h3>
          <p>
            ✓ Thêm {report.added} · Ghi đè {report.replaced} · Địa điểm {report.places} · Bỏ qua {report.skipped.length}
          </p>
          {report.skipped.length > 0 && (
            <details open>
              <summary>Tin bị bỏ qua</summary>
              <ul>
                {report.skipped.map((s, i) => (
                  <li key={i}>
                    Dòng {s.index}: {s.id ?? "Không có mã"} · {s.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}
    </>
  );
}
