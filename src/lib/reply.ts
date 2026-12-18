import type { Brief, Key, Op } from "./brief";
import type { Card } from "./confirm";
import type { Step, Unclear } from "./extract";

import type { Listing } from "./listings";
import { renderDraft as renderTemplate } from "./plan-state";

export function renderDraft(l: Listing, b: Brief, slot: string | null): string {
  return renderTemplate(l, b, slot);
}
export type Choice =
  | { type: "slot"; plan_id: string; listing_id: string; slot: string }
  | { type: "brief"; ops: { op: Op["op"]; key: Key; value?: unknown }[] }
  | { type: "pick"; listing_id: string; step: Step }
  | { type: "send_draft"; plan_id: string }
  | { type: "recreate"; confirmation_id: string };
export type ReplyCard = {
  listing_id: string;
  rank: number;
  title: string;
  price_vnd: number;
  km: number | null;
  stale_price: boolean;
  merged_ids: string[];
  reasons: string[];
};
export type Reply = {
  text: string;
  cards: ReplyCard[];
  assumptions: { text: string; key?: Key }[];
  draft: string | null;
  question: string | null;
  quick: { label: string; choice: Choice }[];
  confirmation: Card | null;
  mode: "model" | "mock" | "rules";
};

/** Blocking a commitment outranks conflicts, references and missing criteria. */
export function pickQuestion(us: Unclear[]): Unclear | null {
  const priority = (u: Unclear) =>
    /cam kết|khung giờ|ngày xem|xác nhận/i.test(u.detail)
      ? 0
      : u.kind === "conflict"
        ? 1
        : u.kind === "reference"
          ? 2
          : u.kind === "missing"
            ? 3
            : 4;
  return us.reduce<Unclear | null>((best, u) => (!best || priority(u) < priority(best) ? u : best), null);
}
