import { body, HttpError, route, settingsSchema, write } from "@/lib/http";
import { getSettings, setSettings } from "@/lib/settings";
import { listOwners } from "@/lib/listings";
import { safeText } from "@/lib/usage-log";

export const POST = route(async (req) => {
  const p = await body(req, settingsSchema);
  return write(() => {
    const patch = {
      ...p,
      ...(p.ownerId === undefined ? {} : { ownerId: p.ownerId === null ? null : safeText(p.ownerId) }),
    };
    const next = { ...getSettings(), ...patch };
    if (next.role === "owner" && !listOwners().some((o) => o.owner_id === next.ownerId))
      throw new HttpError(400, "Vui lòng chọn chủ tin hợp lệ.");
    return setSettings(patch);
  });
});

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
