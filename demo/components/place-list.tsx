import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { kindLabel, type ListingKind } from "@open-deltat/examples/lib/listings";
import { formatPrice } from "@/components/booking/price";

export interface PlaceRow {
  readonly href: string;
  readonly name: string;
  readonly place: string | null;
  readonly kind: ListingKind | null;
  readonly slotMinutes: number;
  readonly priceCents: number | null;
  readonly currency: string;
}

/** What can be booked here, each a way to its page. */
export function PlaceList({ places }: { places: readonly PlaceRow[] }) {
  return (
    <ul className="overflow-hidden rounded-3xl border border-dt-line bg-dt-surface shadow-dt-surface">
      {places.map(({ href, name, place, kind, slotMinutes, priceCents, currency }, i) => (
        <li
          key={href}
          className={`relative flex items-center gap-4 px-5 py-4 transition-colors hover:bg-dt-sunken has-[a:focus-visible]:bg-dt-sunken sm:px-6 ${i > 0 ? "border-t border-dt-line" : ""}`}
        >
          <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <Link href={href} className="text-base font-medium text-dt-ink outline-none after:absolute after:inset-0">
              {name}
            </Link>
            {place ? <p className="text-sm text-dt-ink-2">{place}</p> : null}
            <p className="text-sm text-dt-ink-3">
              {[kind && kindLabel(kind), `${slotMinutes} min`, formatPrice(priceCents, currency)].filter(Boolean).join(" · ")}
            </p>
          </div>
          <ChevronRight aria-hidden className="size-4 shrink-0 text-dt-ink-3" />
        </li>
      ))}
    </ul>
  );
}
