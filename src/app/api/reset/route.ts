import { route } from "@/lib/http";
import { resetAll } from "@/lib/reset";

export const POST = route(async () => resetAll());

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
