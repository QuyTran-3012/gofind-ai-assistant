import { body, HttpError, modelSchema, route } from "@/lib/http";
import { clearKey, modelStatus, setModel } from "@/lib/llm";

export const PUT = route(async (req) => {
  const p = await body(req, modelSchema, 64 * 1024, true);
  const result = setModel(p);
  if (!result.ok) throw new HttpError(400, "URL hoặc tên model không hợp lệ.");
  return modelStatus();
});
export const DELETE = route(async () => {
  clearKey();
  return modelStatus();
});

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
