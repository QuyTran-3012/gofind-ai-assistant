import { body, confirmSchema, route } from "@/lib/http";
import { handleConfirm } from "@/lib/turn";

export const POST = route(async (req) => handleConfirm(await body(req, confirmSchema)));

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
