import { appState, route } from "@/lib/http";

export const GET = route(async () => appState());

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
