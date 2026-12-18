import { useState } from "react";
import type { Brief, Criterion, Key, Values } from "@/lib/brief";
import { useRequest } from "./use-request";
import { api, dateTime, money, type Run } from "@/lib/client";
export const criterionLabels: Record<Key, string> = {
  areas: "Khu vực",
  budget_max: "Ngân sách tối đa",
  budget_min: "Ngân sách tối thiểu",
  bedrooms: "Phòng ngủ",
  pets: "Thú cưng",
  commute_to: "Nơi đi làm",
  min_size: "Diện tích tối thiểu",
};
const statuses = {
  confirmed: "✓ Đã xác nhận",
  inferred: "? Suy đoán, chưa chắc",
  stale: "↻ Cần xem lại",
  missing: "– Chưa có",
};
function display(c: Criterion): string {
  if (c.value === null) return "Chưa có";
  if (c.key === "budget_max" || c.key === "budget_min") return money(c.value as number);
  if (Array.isArray(c.value)) return c.value.join(", ");
  if (typeof c.value === "object")
    return "label" in c.value ? c.value.label : `${c.value.op === "gte" ? "Từ " : ""}${c.value.n} phòng`;
  if (c.key === "pets") return { cat: "Mèo", dog: "Chó", both: "Mèo và chó" }[c.value as Values["pets"]];
  return `${c.value} m²`;
}
function CriterionRow({ c, busy, run }: { c: Criterion; busy: boolean; run: Run }) {
  const { error, execute } = useRequest(run);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [op, setOp] = useState("eq");
  const save = (v: unknown) => execute(() => api("brief", "POST", { key: c.key, value: v }), "Đã lưu tiêu chí.");
  function begin() {
    setValue(
      c.value === null
        ? ""
        : Array.isArray(c.value)
          ? c.value.join(", ")
          : typeof c.value === "object"
            ? "label" in c.value
              ? c.value.label
              : String(c.value.n)
            : String(c.value),
    );
    if (c.key === "bedrooms" && c.value) setOp((c.value as Values["bedrooms"]).op);
    setEditing(true);
  }
  return (
    <article className="criterion">
      <h3>{criterionLabels[c.key]}</h3>
      <p>{display(c)}</p>
      <span
        className={`badge ${c.conflict ? "danger" : c.status === "confirmed" ? "success" : c.status === "inferred" ? "info" : ""}`}
      >
        {c.conflict ? "! Mâu thuẫn" : statuses[c.status]}
      </span>
      {c.source && (
        <details>
          <summary>Nguồn · {c.source.kind === "manual" ? "Sửa tay" : `Chat, lượt ${c.source.turn}`}</summary>
          <p className="plain">{c.source.quote}</p>
          <small>
            Phiên {c.source.session}
            <br />
            Cập nhật: {c.updated_at ? dateTime(c.updated_at) : "Chưa có"}
            <br />
            Xác nhận: {c.confirmed_at ? dateTime(c.confirmed_at) : "Chưa xác nhận"}
          </small>
        </details>
      )}
      {c.conflict && <p>Giá trị đề xuất: {display({ ...c, value: c.conflict.value })}</p>}
      {editing ? (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const v =
              c.key === "areas"
                ? value
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean)
                : c.key === "bedrooms"
                  ? { op, n: Number(value) }
                  : c.key === "commute_to"
                    ? { place_id: null, label: value }
                    : c.key === "pets"
                      ? value
                      : Number(value);
            if ((await save(v)) !== undefined) setEditing(false);
          }}
        >
          <label>
            {criterionLabels[c.key]}
            {c.key === "pets" ? (
              <select
                id={`edit-field-${c.key}`}
                name={c.key}
                required
                value={value}
                onChange={(e) => setValue(e.target.value)}
              >
                <option value="">Chọn thú cưng</option>
                <option value="cat">Mèo</option>
                <option value="dog">Chó</option>
                <option value="both">Mèo và chó</option>
              </select>
            ) : (
              <input
                id={`edit-field-${c.key}`}
                name={c.key}
                autoComplete="off"
                required
                type={["budget_min", "budget_max", "bedrooms", "min_size"].includes(c.key) ? "number" : "text"}
                min={c.key.startsWith("budget") ? 1000000 : c.key === "min_size" ? 0.01 : 0}
                max={c.key.startsWith("budget") ? 200000000 : undefined}
                step={c.key === "min_size" ? "any" : 1}
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            )}
          </label>
          {c.key === "areas" && <small>Phân cách các khu vực bằng dấu phẩy.</small>}
          {c.key === "bedrooms" && (
            <label>
              Điều kiện
              <select name="bedrooms-op" value={op} onChange={(e) => setOp(e.target.value)}>
                <option value="eq">Đúng số phòng</option>
                <option value="gte">Tối thiểu</option>
              </select>
            </label>
          )}
          <div className="actions">
            <button disabled={busy}>Lưu tiêu chí</button>
            <button type="button" disabled={busy} onClick={() => setEditing(false)}>
              Bỏ thay đổi
            </button>
          </div>
        </form>
      ) : (
        <div className="actions">
          {["inferred", "stale"].includes(c.status) && (
            <button disabled={busy} onClick={() => void save(c.value)}>
              ✓ Đồng ý
            </button>
          )}
          <button id={`edit-${c.key}`} disabled={busy} onClick={begin}>
            Sửa {criterionLabels[c.key].toLowerCase()}
          </button>
          <button
            disabled={busy || c.value === null}
            onClick={() => {
              if (window.confirm(`Xóa tiêu chí ${criterionLabels[c.key].toLowerCase()}?`))
                void execute(() => api("brief", "DELETE", { key: c.key }), "Đã xóa tiêu chí.");
            }}
          >
            Xóa
          </button>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}
export function BriefPanel({ brief, busy, run }: { brief: Brief; busy: boolean; run: Run }) {
  const { error, execute } = useRequest(run);
  return (
    <>
      <h2>Nhu cầu của bạn</h2>
      <p className="muted-text">Bạn có thể sửa từng tiêu chí và xác nhận những điều trợ lý tự suy đoán.</p>
      {Object.values(brief).map((c) => (
        <CriterionRow key={c.key} c={c} busy={busy} run={run} />
      ))}
      <button
        disabled={busy}
        onClick={() => {
          if (window.confirm("Xóa hết nhu cầu đã lưu?"))
            void execute(() => api("brief", "DELETE", { all: true }), "Đã xóa hết nhu cầu.");
        }}
      >
        Xóa hết nhu cầu
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
