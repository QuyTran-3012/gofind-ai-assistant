import type { AppState } from "@/lib/http";
const labels = {
  pending: "○ Chờ",
  running: "… Đang chạy",
  done: "✓ Xong",
  waiting_user: "! Chờ bạn",
  skipped: "– Bỏ qua",
  failed: "✕ Lỗi",
};
const colours = {
  pending: "",
  running: "info",
  done: "success",
  waiting_user: "warning",
  skipped: "",
  failed: "danger",
};
export function PlanPanel({ plan: loaded }: { plan: AppState["plan"] }) {
  if (!loaded)
    return (
      <>
        <h2>Kế hoạch</h2>
        <p>Chưa có kế hoạch. Bạn bắt đầu bằng một tin nhắn nhé.</p>
      </>
    );
  const { plan, state } = loaded;
  const used = Object.values(state.steps).reduce((s, v) => s + v.tokens_used, 0);
  const high = used >= plan.budget.total_tokens * 0.8;
  return (
    <>
      <h2>Kế hoạch</h2>
      <p>{plan.goal}</p>
      <p>
        {used.toLocaleString("vi-VN")} / {plan.budget.total_tokens.toLocaleString("vi-VN")} token{" "}
        {high && "· gần hết ngân sách"}
      </p>
      <meter
        className={high ? "high" : ""}
        min={0}
        max={plan.budget.total_tokens || 1}
        value={used}
        aria-label="Token đã dùng so với ngân sách"
      />
      <ol className="steps">
        {plan.subtasks.map((t) => {
          const s = state.steps[t.id];
          return (
            <li key={t.id}>
              <strong>
                {t.id} · {t.goal}
              </strong>
              <p className={`badge ${colours[s?.status ?? "pending"]}`}>{s ? labels[s.status] : labels.pending}</p>
              <small>
                {s?.tokens_used ?? 0} / {t.budget.input_tokens + t.budget.output_tokens} token ·{" "}
                {t.agent === "code" ? "Xử lý bằng code" : "Model"}
                {t.needs_confirmation && " · Cần bạn xác nhận"}
              </small>
              {s?.note && <p>{s.note}</p>}
            </li>
          );
        })}
      </ol>
      <details>
        <summary>Xem JSON kế hoạch và trạng thái</summary>
        <pre>{JSON.stringify(loaded, null, 2)}</pre>
      </details>
    </>
  );
}
