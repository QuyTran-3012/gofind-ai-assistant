import { route } from "@/lib/http";
import { exportLog } from "@/lib/usage-log";

export const GET = route(async () => exportLog());

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
