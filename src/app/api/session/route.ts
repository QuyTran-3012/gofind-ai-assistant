import { route, write } from "@/lib/http";
import { getSettings, newSession } from "@/lib/settings";

export const POST = route(async () =>
  write(() => {
    newSession();
    return getSettings();
  }),
);

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
