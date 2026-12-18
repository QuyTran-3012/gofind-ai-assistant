import { z } from "zod";
import { body, briefSchema, changeBrief, keySchema, route, write } from "@/lib/http";

export const POST = route(async (req) => {
  const p = await body(req, briefSchema);
  return write(() => changeBrief(p.key, p.value));
});
export const DELETE = route(async (req) => {
  const p = await body(req, z.union([z.strictObject({ key: keySchema }), z.strictObject({ all: z.literal(true) })]));
  return write(() => changeBrief("key" in p ? p.key : undefined, undefined, true));
});

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
