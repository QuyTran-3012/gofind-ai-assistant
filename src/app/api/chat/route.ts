import { body, chatSchema, route } from "@/lib/http";
import { handleTurn } from "@/lib/turn";

export const POST = route(async (req) => handleTurn(await body(req, chatSchema)));

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
