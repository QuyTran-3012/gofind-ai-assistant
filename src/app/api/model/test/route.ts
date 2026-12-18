import { body, HttpError, modelSchema, route } from "@/lib/http";
import { modelStatus, setModel, testConnection } from "@/lib/llm";

export const POST = route(async (req) => {
  const p = await body(req, modelSchema, 64 * 1024, true);
  if (!setModel(p).ok) throw new HttpError(400, "URL hoặc tên model không hợp lệ.");
  const result = await testConnection();
  return { ...modelStatus(), ...result };
});

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
