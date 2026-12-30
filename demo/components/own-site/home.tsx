import Link from "next/link";
import { ChevronRight } from "lucide-react";
import type { OwnSite } from "@open-deltat/examples/lib/own-site";
import { Button } from "@open-deltat/examples/components/ui/button";
import { networkCopies } from "@open-deltat/examples/lib/network-live";
import { publicRegistry } from "@open-deltat/examples/lib/public-registry";
import { kindLabel } from "@open-deltat/examples/lib/listings";
import { getSessionPrincipal } from "@open-deltat/examples/lib/auth-session";
import { maySetUpCalendars } from "@open-deltat/examples/lib/accounts-live";
import { formatPrice } from "@/components/booking/price";
import { AmbientBackground } from "@/components/ambient-background";
import { OwnFooter } from "@/components/own-site/footer";

// The front page of a site somebody runs themselves: what can be booked here. Only calendars whose
// owner put them in search are shown; the others are for the people who were sent their link.

export async function OwnHome({ site }: { site: OwnSite }) {
  const places = publicRegistry.list().flatMap((record) => (record.listing && !record.notOpenYet ? [{ record, listing: record.listing }] : []));
  const person = await getSessionPrincipal();
  const owner = person !== null && maySetUpCalendars(person.principalId);
  return (
    <main className="mx-auto flex min-h-full w-full max-w-3xl flex-col gap-8 px-4 pt-12 pb-6 sm:px-6">
      <AmbientBackground />
      <h1 className="text-balance text-[2rem] font-semibold tracking-[-0.025em] text-dt-ink [overflow-wrap:anywhere]">{site.name}</h1>
      {places.length > 0 ? (
        <ul className="overflow-hidden rounded-3xl border border-dt-line bg-dt-surface shadow-dt-surface">
          {places.map(({ record, listing }, i) => (
            <li
              key={record.id}
              className={`relative flex items-center gap-4 px-5 py-4 transition-colors hover:bg-dt-sunken has-[a:focus-visible]:bg-dt-sunken sm:px-6 ${i > 0 ? "border-t border-dt-line" : ""}`}
            >
              <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <Link href={`/b/${record.id}`} className="text-base font-medium text-dt-ink outline-none after:absolute after:inset-0">
                  {record.name}
                </Link>
                <p className="text-sm text-dt-ink-2">{listing.place}</p>
                <p className="text-sm text-dt-ink-3">
                  {kindLabel(listing.kind)} · {record.slotMinutes} min · {formatPrice(record.priceCents, record.currency)}
                </p>
              </div>
              <ChevronRight aria-hidden className="size-4 shrink-0 text-dt-ink-3" />
            </li>
          ))}
        </ul>
      ) : owner ? (
        <Button asChild className="h-11 self-start">
          <Link href="/new">Create a calendar</Link>
        </Button>
      ) : networkCopies().states().length > 0 ? null : (
        <p className="text-dt-ink-2">Nothing can be booked here yet. If you were sent a link to a calendar, open that link.</p>
      )}
      {networkCopies().states().length > 0 ? (
        <Button asChild className="h-11 self-start">
          <Link href="/search">Find a free time near you</Link>
        </Button>
      ) : null}
      <OwnFooter legalNoticeUrl={site.legalNoticeUrl} />
    </main>
  );
}
