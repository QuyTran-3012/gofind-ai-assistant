import { useState } from "react";
import type { ReplyCard } from "@/lib/reply";
import type { Listing } from "@/lib/listings";
import { useRequest } from "./use-request";
import { api, money, type Run } from "@/lib/client";
export function ListingCard({ card, busy, run }: { card: ReplyCard; busy: boolean; run: Run }) {
  const { error, execute } = useRequest(run);
  const [listing, setListing] = useState<Listing | null>(null);
  return (
    <article className={`listing-card${card.rank === 1 ? " best" : ""}`}>
      <small>Hạng {card.rank}</small>
      <h3>{card.title}</h3>
      <strong>{money(card.price_vnd)}</strong>
      {card.stale_price && <span className="badge warning">↻ Giá cũ</span>}
      {card.km !== null && <p>~{card.km.toLocaleString("vi-VN", { maximumFractionDigits: 1 })} km (ước tính)</p>}
      <ul>
        {card.reasons.map((r, i) => (
          <li key={i}>{r}</li>
        ))}
      </ul>
      {card.merged_ids.length > 1 && (
        <details>
          <summary>Đã gộp {card.merged_ids.length} tin</summary>
          <ul>
            {card.merged_ids.map((id) => (
              <li key={id}>{id}</li>
            ))}
          </ul>
        </details>
      )}
      <button
        disabled={busy && !listing}
        aria-expanded={listing !== null}
        onClick={() => {
          if (listing) return setListing(null);
          void execute(() => api<Listing>(`listings/${encodeURIComponent(card.listing_id)}`), "Đã tải chi tiết tin.", {
            onSuccess: setListing,
          });
        }}
      >
        {listing ? "Ẩn chi tiết" : "Xem chi tiết và liên hệ"}
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {listing && (
        <div className="plain">
          <p>{listing.address_hint}</p>
          <p>{listing.description}</p>
          <p>
            Liên hệ: {listing.contact.name} · {listing.contact.phone}
          </p>
          <small>Chỉ chủ của tin này mới xem được số đầy đủ.</small>
        </div>
      )}
    </article>
  );
}
