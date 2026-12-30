import Link from "next/link";
import { getSessionPrincipal } from "@open-deltat/examples/lib/auth-session";
import type { FreeSpots, SearchHit, SearchQuery } from "@open-deltat/examples/lib/calendar-search";
import { searchAs } from "@open-deltat/examples/lib/calendar-search-live";
import { callerIp } from "@open-deltat/examples/lib/caller";
import { kindLabel } from "@open-deltat/examples/lib/listings";
import { Button } from "@open-deltat/examples/components/ui/button";
import { bookingHref } from "@/components/booking/booker-refusal";
import { dayKeyIn } from "@/components/booking/open-days";
import { formatPrice } from "@/components/booking/price";
import { ElsewhereCard } from "@/components/search/elsewhere-card";
import { widerSearches, type SearchForm } from "@/components/search/search-request";

const CARD_LIST = "overflow-hidden rounded-3xl border border-dt-line bg-dt-surface shadow-dt-surface";

export async function SearchResults({ form, near, query }: { form: SearchForm; near: string; query: SearchQuery }) {
  const person = await getSessionPrincipal();
  const found = await searchAs(person ? { principalId: person.principalId } : { address: await callerIp() }, query);
  if (!found.ok) {
    return (
      <p role="alert" className="text-dt-ink-2">
        {found.error}
      </p>
    );
  }
  const { hits, farther, elsewhere } = found.value;
  const count = hits.length + elsewhere.length;
  if (count === 0) return <NothingFree form={form} near={near} farther={farther} />;
  const cards = [
    ...hits.map((hit) => ({ key: hit.id, km: hit.km, card: <HitCard hit={hit} people={query.people} /> })),
    ...elsewhere.map((hit) => ({ key: hit.bookingLink, km: hit.km, card: <ElsewhereCard hit={hit} /> })),
  ].sort((a, b) => a.km - b.km);
  return (
    <section className="flex flex-col gap-4">
      <div role="status">
        <h2 className="text-lg font-semibold tracking-[-0.01em] text-dt-ink">
          {count} {count === 1 ? "calendar" : "calendars"} with free times near {near}
        </h2>
        <p className="text-sm text-dt-ink-3">Nearest first. Times are local to each place.</p>
      </div>
      <ul className={CARD_LIST}>
        {cards.map(({ key, card }, i) => (
          <li key={key} className={i > 0 ? "border-t border-dt-line" : undefined}>
            {card}
          </li>
        ))}
      </ul>
      {farther > 0 ? (
        <p className="text-sm text-dt-ink-2">
          {farther} more {farther === 1 ? "calendar matches" : "calendars match"} farther away. Narrow the search to see what is free there.
        </p>
      ) : null}
    </section>
  );
}

/** Seats of one booking need not be side by side, so nothing here says they are. */
const countOf = (spots: FreeSpots) =>
  spots.kind === "each" ? `${spots.free} free` : spots.spots.every((s) => s.people === 1) ? `${spots.spots.length} single places` : `at ${spots.spots.length} tables`;

export function HitCard({ hit, people }: { hit: SearchHit; people: number | null }) {
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: hit.timezone, hour: "2-digit", minute: "2-digit" });
  const date = new Intl.DateTimeFormat("en-GB", { timeZone: hit.timezone, weekday: "short", day: "numeric", month: "short" });
  const days = [...Map.groupBy(hit.slots, (slot) => dayKeyIn(slot.start, hit.timezone))];
  const [firstDay] = days[0] ?? [];
  const [first] = hit.slots;
  // A place opens on the first time that fits, for as many people as were asked for.
  const href = first?.spots
    ? `${bookingHref(hit.id, { at: first.start })}${people ? `&people=${people}` : ""}`
    : firstDay
      ? bookingHref(hit.id, { day: firstDay })
      : `/b/${hit.id}`;
  return (
    <Link
      href={href}
      className="flex flex-col gap-3 px-5 py-4 outline-none transition-colors hover:bg-dt-sunken focus-visible:bg-dt-sunken sm:px-6"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <p className="text-[15px] font-medium text-dt-ink">{hit.name}</p>
          <p className="text-[13px] text-dt-ink-2">{hit.place}</p>
          <p className="text-[13px] text-dt-ink-3">
            {kindLabel(hit.kind)} · {hit.km < 1 ? "under 1" : hit.km.toFixed(hit.km < 10 ? 1 : 0)} km away
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-[15px] font-medium tabular-nums text-dt-ink">
            {hit.pricesDiffer ? "from " : null}
            {formatPrice(hit.priceCents, hit.currency)}
          </p>
          <p className="text-[13px] text-dt-ink-3">{hit.slotMinutes} min</p>
        </div>
      </div>
      <dl className="flex flex-col gap-1 text-sm tabular-nums">
        {days.map(([key, slots]) => (
          <div key={key} className="flex gap-3">
            <dt className="w-20 shrink-0 text-dt-ink-3">{date.format(slots[0]?.start)}</dt>
            <dd className="text-dt-ink-2">{slots.map((slot) => `${clock.format(slot.start)}${slot.spots ? ` (${countOf(slot.spots)})` : ""}`).join(", ")}</dd>
          </div>
        ))}
      </dl>
      {hit.moreSlots > 0 || hit.slots.some((s) => s.needsApproval) ? (
        <p className="text-[13px] text-dt-ink-3">
          {[
            hit.moreSlots > 0 && `${hit.moreSlots} more free ${hit.moreSlots === 1 ? "time" : "times"}`,
            hit.takesRequests ? "The owner confirms each booking" : hit.slots.some((s) => s.needsApproval) && "The owner confirms what starts soon",
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : null}
    </Link>
  );
}

function NothingFree({ form, near, farther }: { form: SearchForm; near: string; farther: number }) {
  const wider = widerSearches(form);
  return (
    <section className="flex flex-col gap-4">
      <div role="status">
        <h2 className="text-lg font-semibold tracking-[-0.01em] text-dt-ink">
          {farther > 0 ? `Nothing free at the nearest calendars around ${near}` : `Nothing free within ${form.km} km of ${near}`}
        </h2>
        <p className="text-sm text-dt-ink-2">
          Search finds only calendars whose owners listed them.{" "}
          <Link href="/dashboard" className="font-medium text-dt-accent-ink underline decoration-dt-accent/40 underline-offset-4">
            List yours
          </Link>
        </p>
      </div>
      {wider.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-dt-ink-2">Try:</span>
          {wider.map(({ label, href }) => (
            <Button key={label} asChild variant="outline" className="h-11 sm:h-9">
              <Link href={href}>{label}</Link>
            </Button>
          ))}
        </div>
      ) : null}
    </section>
  );
}

export function SearchResultsLoading() {
  return (
    <div role="status" aria-label="Searching" className={CARD_LIST}>
      {[0, 1, 2].map((i) => (
        <div key={i} className={`flex animate-pulse flex-col gap-3 px-5 py-4 motion-reduce:animate-none sm:px-6 ${i > 0 ? "border-t border-dt-line" : ""}`}>
          <div className="h-4 w-1/2 rounded bg-dt-sunken" />
          <div className="h-3 w-1/3 rounded bg-dt-sunken" />
          <div className="h-3 w-3/4 rounded bg-dt-sunken" />
        </div>
      ))}
    </div>
  );
}
