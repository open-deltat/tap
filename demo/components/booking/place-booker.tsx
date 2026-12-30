"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { CalendarCheck, Globe, Loader2, Minus, Plus, TriangleAlert } from "lucide-react";
import { Button } from "@open-deltat/examples/components/ui/button";
import { getPlaceDay, getPublicOpenTime } from "@open-deltat/examples/actions/public-booking";
import type { FloorItem } from "@open-deltat/examples/lib/floor-plan";
import type { Place, PlaceTime } from "@open-deltat/examples/lib/place-times";
import { FloorSurface, ItemShape, MarkShape, type ItemTone } from "@/components/floor/floor-drawing";
import { PHONE_SHEET, keepInView } from "@/components/floor/phone-sheet";
import { cn } from "@/lib/utils";
import type { Slot } from "./slots";
import type { Prefill } from "./prefill";
import { formatPrice } from "./price";
import { HoldForm } from "./hold-form";
import { useHold, type Held } from "./use-hold";
import { dayKeyIn, noFreeTimesMessage, openingDay, pickerDateOf, placeTimesByDay, type DayKey } from "./open-days";
import { signInHref, SIGN_IN_TO_BOOK } from "./booker-refusal";

/** How old the colours may get while somebody is looking. Holding asks deltat again either way. */
const REFRESH_MS = 10_000;

const CHIP =
  "h-11 shrink-0 rounded-md border px-3 text-sm font-medium tabular-nums whitespace-nowrap transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:h-9";
const chip = (on: boolean) => cn(CHIP, on ? "border-dt-ink bg-dt-ink text-dt-on-ink" : "border-dt-line-strong hover:bg-dt-sunken text-dt-ink");

export function PlaceBooker({
  place,
  pickedId,
  paidIds,
  prefill,
  signedIn,
  autoPayCard,
}: {
  place: Place;
  /** The table or seat the link was for. */
  pickedId: string | null;
  /** What is paid for by card when it is booked. */
  paidIds: readonly string[];
  prefill: Prefill;
  signedIn: boolean;
  autoPayCard: string | null;
}) {
  const { floor, timezone: tz } = place;
  const params = useSearchParams();
  /** The exact time a link names, in ms. */
  const [askedAt] = useState(() => Number(params.get("at")) || null);
  const askedDay = params.get("day");

  const [open, setOpen] = useState<{ byDay: ReadonlyMap<DayKey, Slot[]>; horizonDays: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [day, setDay] = useState<DayKey | null>(null);
  /** The time chosen by hand or by the link. Until then the first with something free is shown. */
  const [chosen, setChosen] = useState<number | null>(askedAt);
  /** What is free, for the day it was read for. */
  const [read, setRead] = useState<{ day: DayKey; times: readonly PlaceTime[] } | null>(null);
  const [booked, setBooked] = useState<Held | null>(null);

  const largest = Math.max(...floor.items.map((i) => i.people));
  /** Rows of single seats, where two people take two seats and not one that is large enough. */
  const seated = floor.items.filter((i) => i.people === 1).length > floor.items.length / 2;
  const [people, setPeople] = useState(() => Math.min(Math.max(1, Math.floor(Number(params.get("people"))) || 1), seated ? 1 : largest));
  const fits = useMemo(() => floor.items.filter((i) => i.people >= people), [floor.items, people]);

  const itemById = useMemo(() => new Map(floor.items.map((i) => [i.id, i])), [floor.items]);
  const nameOf = (id: string) => itemById.get(id)?.name ?? "";
  const priceOf = (item: FloorItem) => item.priceCents ?? place.priceCents;
  /** Nothing where it costs nothing: "Free" beside a table would read as "not taken". */
  const costOf = (item: FloorItem) => (priceOf(item) ? formatPrice(priceOf(item), place.currency) : null);

  useEffect(() => {
    let left = false;
    getPublicOpenTime(place.id)
      .then(({ horizonDays, spans }) => {
        if (left) return;
        const now = Date.now();
        const byDay = placeTimesByDay(place, spans, now, horizonDays);
        setOpen({ byDay, horizonDays });
        // Read again whenever the server sends the place anew. Whoever is on a day by then stays there.
        const first = openingDay(byDay, dayKeyIn(now, tz), askedAt === null ? askedDay : dayKeyIn(askedAt, tz));
        setDay((current) => (current !== null && byDay.has(current) ? current : first));
      })
      .catch(() => !left && setFailed(true));
    return () => {
      left = true;
    };
  }, [place, tz, askedAt, askedDay]);

  // Only the latest question may answer: a slow reply for another day, or from before a refresh, is old.
  const asked = useRef(0);
  const load = useCallback(async () => {
    if (day === null) return;
    asked.current += 1;
    const mine = asked.current;
    try {
      const times = await getPlaceDay(place.id, day);
      if (mine !== asked.current) return;
      setRead({ day, times });
      setFailed(false);
    } catch {
      if (mine === asked.current) setFailed(true);
    }
  }, [place.id, day]);

  const hold = useHold({ pageId: place.id, prefill, signedIn, reload: load, onBooked: setBooked });
  const { held, signInFor, refresh } = hold;

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const free = useMemo(() => new Map(read?.day === day ? read.times.map((t) => [t.start, new Set(t.free)]) : []), [read, day]);
  const slots = (day && open?.byDay.get(day)) || [];
  const freeCount = (slot: Slot) => fits.filter((i) => free.get(slot.start)?.has(i.id)).length;
  const known = read?.day === day;
  const slot = slots.find((s) => s.start === chosen) ?? slots.find((s) => freeCount(s) > 0) ?? slots.at(0) ?? null;
  const freeNow = slot ? free.get(slot.start) : undefined;

  // The language of the visitor for words, the place's zone for the clock, on 24 hours as in search.
  const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: tz });
  const shortDay = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
  const longDay = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" });
  const at = (ms: number) => `${longDay.format(pickerDateOf(dayKeyIn(ms, tz)))}, ${clock.format(ms)}`;
  const viewerTz = Intl.DateTimeFormat().resolvedOptions().timeZone;

  const shownName = itemById.get(held?.id ?? signInFor?.id ?? "")?.name;
  useEffect(() => {
    if (shownName !== undefined) keepInView(shownName);
  }, [shownName]);

  /** Another day, time or party is another choice, so what was held for the old one is given back. */
  const change = (apply: () => void) => {
    // A payment or a hold on its way is for what is shown now, so nothing moves until it is answered.
    if (hold.pending) return;
    hold.letGo();
    setBooked(null);
    apply();
  };
  const pick = (item: FloorItem) => {
    if (!slot || hold.pending || held?.id === item.id) return;
    setBooked(null);
    // From here on this time is meant, also when its last table is the one being held.
    setChosen(slot.start);
    hold.pick({ id: item.id, start: slot.start, end: slot.end });
  };

  const toneOf = (item: FloorItem): ItemTone => {
    if (held?.id === item.id || booked?.id === item.id) return "picked";
    if (!known) return "quiet";
    if (!freeNow?.has(item.id)) return "taken";
    return item.people >= people ? "free" : "quiet";
  };
  const labelOf = (item: FloorItem, tone: ItemTone) =>
    [
      item.name,
      largest > 1 && `for ${item.people}`,
      costOf(item),
      tone === "picked" ? "yours" : tone === "taken" ? "taken" : tone === "quiet" && known ? "too small" : tone === "free" && "free",
    ]
      .filter(Boolean)
      .join(", ");

  /** What the free ones cost, from the cheapest to the dearest. Null where nothing does. */
  const costs = fits.filter((i) => freeNow?.has(i.id)).map((i) => priceOf(i) ?? 0);
  const [cheapest, dearest] = [Math.min(...costs), Math.max(...costs)];
  const prices =
    costs.length === 0 || dearest === 0
      ? null
      : cheapest === dearest
        ? formatPrice(dearest, place.currency)
        : cheapest === 0
          ? `up to ${formatPrice(dearest, place.currency)}`
          : `${formatPrice(cheapest, place.currency)} to ${formatPrice(dearest, place.currency)}`;

  if (failed && !open) {
    return (
      <Notice>
        <TriangleAlert className="size-5 text-dt-ink-3" />
        <p>The times could not be loaded.</p>
        <Button variant="outline" onClick={() => window.location.reload()}>
          Try again
        </Button>
      </Notice>
    );
  }
  if (open && open.byDay.size === 0) return <Notice>{noFreeTimesMessage(open.horizonDays)}</Notice>;

  const offered = pickedId === null ? undefined : itemById.get(pickedId);
  const offer = offered && !held && !booked && slot && freeNow?.has(offered.id) ? offered : null;
  const heldItem = held && itemById.get(held.id);
  const panelOpen = held !== null || signInFor !== null || booked !== null;

  return (
    // Room below on a phone, so that a table at the foot of the plan can rise above the sheet.
    <div className={cn("flex flex-col gap-4", panelOpen && "max-lg:pb-[70dvh]")}>
      <div className="flex flex-col gap-3">
        <Strip label="Day">
          {[...(open?.byDay.keys() ?? [])].map((key) => (
            <button key={key} type="button" aria-pressed={key === day} className={chip(key === day)} onClick={() => change(() => setDay(key))}>
              {shortDay.format(pickerDateOf(key))}
            </button>
          ))}
        </Strip>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <Strip label="Time">
            {slots.map((s) => {
              const full = known && freeCount(s) === 0;
              return (
                <button
                  key={s.start}
                  type="button"
                  aria-pressed={s === slot}
                  className={cn(chip(s === slot), full && s !== slot && "text-dt-ink-3")}
                  onClick={() => change(() => setChosen(s.start))}
                >
                  {clock.format(s.start)}
                  {full ? <span className="font-normal"> · full</span> : null}
                </button>
              );
            })}
          </Strip>
          {largest > 1 && !seated && open ? (
            <div role="group" aria-label="People" className="flex items-center gap-1">
              <Button variant="outline" size="icon" className="size-11 sm:size-9" aria-label="Fewer people" onClick={() => change(() => setPeople((p) => Math.max(1, p - 1)))}>
                <Minus />
              </Button>
              <span aria-live="polite" className="min-w-20 text-center text-sm font-medium tabular-nums">
                {people} {people === 1 ? "person" : "people"}
              </span>
              <Button variant="outline" size="icon" className="size-11 sm:size-9" aria-label="More people" onClick={() => change(() => setPeople((p) => Math.min(largest, p + 1)))}>
                <Plus />
              </Button>
            </div>
          ) : null}
        </div>
        {viewerTz === tz ? null : (
          <p className="flex items-center gap-1 text-xs text-dt-ink-3">
            <Globe className="size-3" />
            Times shown in {tz.replaceAll("_", " ")}
          </p>
        )}
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_19rem] lg:items-start">
        <div className="rounded-2xl border border-dt-line bg-dt-surface p-3 shadow-dt-surface sm:p-5 lg:order-first">
          <FloorSurface room={floor} drawn={floor} label={`Floor plan of ${place.name}`}>
            {floor.marks.map((mark, i) => (
              <MarkShape key={i} mark={mark} />
            ))}
            {floor.items.map((item) => {
              const tone = toneOf(item);
              return (
                <ItemShape
                  key={item.id}
                  item={item}
                  tone={tone}
                  ring={offer?.id === item.id || signInFor?.id === item.id}
                  pressLabel={labelOf(item, tone)}
                  onPress={tone === "free" ? () => pick(item) : undefined}
                />
              );
            })}
          </FloorSurface>
        </div>

        {panelOpen ? (
          <div className={cn(PHONE_SHEET, "flex flex-col gap-4 lg:rounded-2xl lg:border lg:p-5 lg:shadow-dt-surface")}>
            {held && heldItem ? (
              <HoldForm
                key={held.holdId}
                hold={hold}
                title={heldItem.people > 1 ? `Holding ${heldItem.name}, seats ${heldItem.people}` : `Holding ${heldItem.name}`}
                when={at(held.start)}
                priceCents={priceOf(heldItem)}
                currency={place.currency}
                paidByCard={paidIds.includes(held.id)}
                autoPayCard={autoPayCard}
                autoFocus={prefill.name === ""}
              />
            ) : signInFor ? (
              <Answer title={nameOf(signInFor.id)} when={at(signInFor.start)}>
                <p className="text-sm text-dt-ink-2">{SIGN_IN_TO_BOOK}</p>
                <div className="flex gap-2">
                  <Button asChild className="h-11 flex-1 sm:h-9">
                    <a href={signInHref(signInFor.id, { at: signInFor.start })}>Sign in</a>
                  </Button>
                  <Button variant="ghost" className="h-11 sm:h-9" onClick={hold.letGo}>
                    Back
                  </Button>
                </div>
              </Answer>
            ) : booked ? (
              <Answer title={`${nameOf(booked.id)} is yours`} when={at(booked.start)} icon={<CalendarCheck className="size-6 text-dt-accent" />}>
                <div className="flex flex-col gap-2">
                  {signedIn ? (
                    <Button asChild className="h-11 sm:h-9">
                      <Link href="/dashboard/bookings">Your bookings</Link>
                    </Button>
                  ) : null}
                  <Button variant={signedIn ? "ghost" : "outline"} className="h-11 sm:h-9" onClick={() => setBooked(null)}>
                    Book another
                  </Button>
                </div>
              </Answer>
            ) : null}
          </div>
        ) : null}

        {/* Stays above the plan on a phone while the sheet is open, so that the plan does not jump under the finger. */}
        <div
          className={cn(
            "order-first flex flex-col gap-4 lg:order-last lg:rounded-2xl lg:border lg:border-dt-line lg:bg-dt-surface lg:p-5 lg:shadow-dt-surface",
            panelOpen && "lg:hidden"
          )}
        >
          {!slot || !known ? (
            <p className="flex items-center gap-2 text-sm text-dt-ink-2">
              {failed ? (
                <>
                  What is free could not be loaded.
                  <Button variant="outline" size="sm" onClick={() => void refresh()}>
                    Try again
                  </Button>
                </>
              ) : (
                <>
                  <Loader2 className="size-4 animate-spin motion-reduce:animate-none" /> Loading…
                </>
              )}
            </p>
          ) : (
            <>
              <div aria-live="polite">
                <p className="text-sm text-dt-ink-2">{at(slot.start)}</p>
                <p className="text-lg font-semibold tracking-tight text-dt-ink">
                  {freeCount(slot) === 0 ? "Nothing free for you then" : `${freeCount(slot)} free`}
                </p>
              </div>
              {offer ? (
                <Button className="h-11 sm:h-9" disabled={hold.pending} onClick={() => pick(offer)}>
                  {["Book " + offer.name, costOf(offer)].filter(Boolean).join(", ")}
                </Button>
              ) : offered && !panelOpen && freeNow && !freeNow.has(offered.id) ? (
                <p className="text-sm text-dt-ink-2">{offered.name} is taken then.</p>
              ) : null}
              {seated ? <p className="text-sm text-dt-ink-2">One seat per booking. Book the next one right after.</p> : null}
              <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-dt-ink-2">
                <Key className="border-dt-accent bg-dt-accent-soft">{prices ? `Free, ${prices}` : "Free"}</Key>
                <Key className="border-transparent bg-dt-ink-3/25">Taken</Key>
                {fits.length < floor.items.length ? <Key className="border-dt-line-strong bg-dt-surface">Too small</Key> : null}
              </ul>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** One row of choices that scrolls sideways when it is longer than the screen. */
function Strip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="-mx-1 flex min-h-13 min-w-0 gap-2 overflow-x-auto p-1 [scrollbar-width:none] sm:min-h-11">
      {children}
    </div>
  );
}

function Answer({ title, when, icon, children }: { title: string; when: string; icon?: ReactNode; children: ReactNode }) {
  return (
    <div role="status" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        {icon}
        <p className="text-lg font-semibold tracking-tight text-dt-ink">{title}</p>
        <p className="text-sm text-dt-ink-2">{when}</p>
      </div>
      {children}
    </div>
  );
}

const Key = ({ className, children }: { className: string; children: ReactNode }) => (
  <li className="flex items-center gap-1.5">
    <span aria-hidden className={cn("size-3.5 rounded-[4px] border", className)} />
    {children}
  </li>
);

const Notice = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-dt-line-strong px-6 py-16 text-center text-sm text-dt-ink-2">{children}</div>
);
