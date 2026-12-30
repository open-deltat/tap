import { ArrowUpRight } from "lucide-react";
import type { HitElsewhere } from "@open-deltat/examples/lib/network-search";
import { kindLabel } from "@open-deltat/examples/lib/listings";
import { dayKeyIn } from "@/components/booking/open-days";
import { formatPrice } from "@/components/booking/price";

// A place on somebody else's server. Where it is booked and whose website stands behind it are said
// before the times, because both decide whether to go there; the card leaves this site.

export function ElsewhereCard({ hit }: { hit: HitElsewhere }) {
  const { listing } = hit;
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: listing.timezone, hour: "2-digit", minute: "2-digit" });
  const date = new Intl.DateTimeFormat("en-GB", { timeZone: listing.timezone, weekday: "short", day: "numeric", month: "short" });
  const days = [...Map.groupBy(hit.slots, (slot) => dayKeyIn(slot.start, listing.timezone))];
  return (
    <a
      href={hit.bookingLink}
      rel="nofollow noreferrer"
      className="flex flex-col gap-3 px-5 py-4 outline-none transition-colors hover:bg-dt-sunken focus-visible:bg-dt-sunken sm:px-6"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <p className="text-[15px] font-medium text-dt-ink">{listing.name}</p>
          <p className="text-[13px] text-dt-ink-2">{listing.place}</p>
          <p className="text-[13px] text-dt-ink-3">
            {kindLabel(listing.kind)} · {hit.km < 1 ? "under 1" : hit.km.toFixed(hit.km < 10 ? 1 : 0)} km away
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-[15px] font-medium tabular-nums text-dt-ink">
            {listing.pricesDiffer ? "from " : null}
            {formatPrice(listing.priceCents, listing.currency)}
          </p>
          <p className="text-[13px] text-dt-ink-3">{listing.slotMinutes} min</p>
        </div>
      </div>
      <p className="flex items-start gap-1.5 text-[13px] text-dt-ink-2 [overflow-wrap:anywhere]">
        <ArrowUpRight aria-hidden className="mt-px size-4 shrink-0" />
        <span>
          Linked from <strong className="font-medium text-dt-ink">{hit.website}</strong>, booked at <strong className="font-medium text-dt-ink">{hit.server}</strong>
        </span>
      </p>
      <dl className="flex flex-col gap-1 text-sm tabular-nums">
        {days.map(([key, slots]) => (
          <div key={key} className="flex gap-3">
            <dt className="w-20 shrink-0 text-dt-ink-3">{date.format(slots[0]?.start)}</dt>
            <dd className="text-dt-ink-2">{slots.map((slot) => clock.format(slot.start)).join(", ")}</dd>
          </div>
        ))}
      </dl>
      <p className="text-[13px] text-dt-ink-3">
        {[
          hit.moreSlots > 0 && `${hit.moreSlots} more free ${hit.moreSlots === 1 ? "time" : "times"}`,
          `As of ${clock.format(listing.signedAt)}`,
          listing.takesRequests && "The owner confirms each booking",
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
    </a>
  );
}
