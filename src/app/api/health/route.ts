import { route } from "@/lib/http";

export const GET = route(async () => ({ ok: true }));

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
