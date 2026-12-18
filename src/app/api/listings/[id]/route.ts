import { HttpError, route } from "@/lib/http";
import { getListingFor } from "@/lib/listings";
import { getSettings } from "@/lib/settings";

export const GET = route(async (req) => {
  let id: string;
  try {
    id = decodeURIComponent(new URL(req.url).pathname.split("/").at(-1)!);
  } catch {
    throw new HttpError(400, "Mã tin đăng không hợp lệ.");
  }
  const listing = getListingFor(id, getSettings());
  if (!listing) throw new HttpError(404, "Không tìm thấy tin đăng.");
  return listing;
});

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
