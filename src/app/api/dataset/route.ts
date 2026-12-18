import { body, datasetSchema, HttpError, route, write } from "@/lib/http";
import { importDataset } from "@/lib/listings";

export const POST = route(async (req) => {
  const p = await body(req, datasetSchema, 5 * 1024 * 1024);
  return write(() => {
    const report = importDataset(p.data, p.mode);
    if (!report.ok) throw new HttpError(400, report.error ?? "Dữ liệu không hợp lệ.");
    return report;
  });
});

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
