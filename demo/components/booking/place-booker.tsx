"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { CalendarCheck, Globe, Loader2, Minus, Plus, TriangleAlert } from "lucide-react";
import { Button } from "@open-deltat/examples/components/ui/button";
import { getPlaceDay, getPublicOpenTime } from "@open-deltat/examples/actions/public-booking";
import { CEILINGS, askedOf } from "@open-deltat/examples/lib/booking-rules";
import { largestParty, mostTogetherAt, tablesFor, type FloorItem } from "@open-deltat/examples/lib/floor-plan";
import type { Place, PlaceTime } from "@open-deltat/examples/lib/place-times";
import { FloorSurface, ItemShape, MarkShape, type ItemTone } from "@/components/floor/floor-drawing";
import { PHONE_SHEET, keepInView } from "@/components/floor/phone-sheet";
import { useElsewhere, useLocale } from "@/lib/use-locale";
import { cn } from "@/lib/utils";
import type { Slot } from "./slots";
import type { Prefill } from "./prefill";
import { formatPrice } from "./price";
import { HoldForm } from "./hold-form";
import { BookedNext, type Confirmed } from "./booked-next";
import { useHold } from "./use-hold";
import { dayKeyIn, noFreeTimesMessage, openDays, openingDay, pickerDateOf, type DayKey, type OpenDays } from "./open-days";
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
  isOwner,
  autoPayCard,
  mailOn,
  under,
}: {
  place: Place;
  /** The table or seat the link was for. */
  pickedId: string | null;
  /** What is paid for by card when it is booked. */
  paidIds: readonly string[];
  prefill: Prefill;
  signedIn: boolean;
  /** The rules do not bind the owner on their own plan. */
  isOwner: boolean;
  autoPayCard: string | null;
  mailOn: boolean;
  /** The short name whose page this is on. */
  under?: string;
}) {
  const { floor, timezone: tz } = place;
  const params = useSearchParams();
  /** The exact time a link names, in ms. */
  const [askedAt] = useState(() => Number(params.get("at")) || null);
  const askedDay = params.get("day");

  const [open, setOpen] = useState<(OpenDays & { readonly readAt: number }) | null>(null);
  const [failed, setFailed] = useState(false);
  const [day, setDay] = useState<DayKey | null>(null);
  /** The time chosen by hand or by the link. Until then the first with something free is shown. */
  const [chosen, setChosen] = useState<number | null>(askedAt);
  /** What is free, for the day it was read for. */
  const [read, setRead] = useState<{ day: DayKey; times: readonly PlaceTime[] } | null>(null);
  const [booked, setBooked] = useState<Confirmed | null>(null);
  const itemById = useMemo(() => new Map(floor.items.map((i) => [i.id, i])), [floor.items]);
  /** What the visitor wants to book together, in the order they picked it. A link can bring some along. */
  const [picks, setPicks] = useState<readonly string[]>(() =>
    [...new Set([pickedId ?? "", ...(params.get("more") ?? "").split(",")])].filter((id) => itemById.has(id))
  );
  /** Nothing limits the owner but what one booking can hold. */
  const most = isOwner ? CEILINGS.together : mostTogetherAt(place);

  const largest = Math.max(...floor.items.map((i) => i.people));
  /** Rows of single seats, where two people take two seats and not one that is large enough. */
  const seated = floor.items.filter((i) => i.people === 1).length > floor.items.length / 2;
  const mostPeople = seated ? 1 : largestParty(floor.items, most);
  const [people, setPeople] = useState(() => Math.min(Math.max(1, Math.floor(Number(params.get("people"))) || 1), mostPeople));

  const itemsOf = (ids: readonly string[]) => ids.flatMap((id) => itemById.get(id) ?? []);
  const namesOf = (ids: readonly string[]) => itemsOf(ids).map((i) => i.name).join(", ");
  const priceOf = (item: FloorItem) => item.priceCents ?? place.priceCents;
  const totalOf = (ids: readonly string[]) => itemsOf(ids).reduce((sum, i) => sum + (priceOf(i) ?? 0), 0);
  /** How many people fit at these together. Of single seats everybody sees how many there are. */
  const seatsOf = (ids: readonly string[]) => {
    const picked = itemsOf(ids);
    return picked.some((i) => i.people > 1) ? `, ${picked.length > 1 ? "together for" : "for"} ${picked.reduce((sum, i) => sum + i.people, 0)}` : "";
  };
  /** Nothing where it costs nothing: "Free" beside a table would read as "not taken". */
  const costOf = (item: FloorItem) => (priceOf(item) ? formatPrice(priceOf(item), place.currency) : null);

  useEffect(() => {
    let left = false;
    getPublicOpenTime(place.id)
      .then((read) => {
        if (left) return;
        const now = Date.now();
        const days = openDays(place, read, now);
        const { byDay } = days;
        setOpen({ ...days, readAt: now });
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

  const hold = useHold({
    pageId: place.id,
    asked: askedOf(place.rules, isOwner),
    prefill,
    reload: load,
    onBooked: (done) => {
      setBooked(done);
      setPicks([]);
    },
  });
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
  /** Where these people sit then: one table, or several together where no single one is large enough. */
  const roomAt = (slot: Slot) => tablesFor(people, floor.items.filter((i) => free.get(slot.start)?.has(i.id)), most);
  const known = read?.day === day;
  const slot = slots.find((s) => s.start === chosen) ?? slots.find((s) => roomAt(s) !== null) ?? slots.at(0) ?? null;
  const freeNow = slot ? free.get(slot.start) : undefined;
  const room = slot ? roomAt(slot) : null;
  const together = room !== null && room.length > 1 ? room : null;
  /** The ones to choose from: large enough, or any at all while it takes several. */
  const fits = floor.items.filter((i) => together !== null || i.people >= people);
  const freeCount = fits.filter((i) => freeNow?.has(i.id)).length;

  // The language of the visitor for words, the place's zone for the clock, on 24 hours as in search.
  const locale = useLocale();
  const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: tz });
  const shortDay = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short" });
  const longDay = new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long" });
  const at = (ms: number) => `${longDay.format(pickerDateOf(dayKeyIn(ms, tz)))}, ${clock.format(ms)}`;
  const elsewhere = useElsewhere(tz);

  /** What the visitor holds is not free either, and neither is what they are just giving back. */
  const settled = known && freeNow !== undefined && held === null && !hold.pending && !hold.lettingGo;
  const picked = settled ? picks.filter((id) => freeNow.has(id)) : picks;
  const lost = settled ? picks.filter((id) => !freeNow.has(id)) : [];

  const shownName = itemById.get(picked.at(-1) ?? "")?.name;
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
  /** Pick a table or seat, or put it back. Nothing is held until all are picked. */
  const toggle = (item: FloorItem) => {
    if (!slot || hold.pending) return;
    const off = picked.includes(item.id);
    if (!off && picked.length >= most) {
      toast.info(isOwner ? `At most ${most} can be booked in one go.` : `You can book ${most} here at once. For more, ask them directly.`);
      return;
    }
    // Another choice, so what was held for the old one is given back.
    hold.letGo();
    setBooked(null);
    // From here on this time is meant, also when its last table is the one being picked.
    setChosen(slot.start);
    setPicks(off ? picked.filter((id) => id !== item.id) : [...picked, item.id]);
  };
  const pickAll = (ids: readonly string[]) => {
    setChosen(slot?.start ?? null);
    setPicks(ids);
  };
  const book = () => {
    const [first, ...more] = picked;
    if (!slot || !first) return;
    setPicks(picked);
    hold.pick({ ids: [first, ...more], price: { amountCents: totalOf(picked), currency: place.currency }, start: slot.start, end: slot.end });
  };

  const toneOf = (item: FloorItem): ItemTone => {
    if (picked.includes(item.id) || booked?.ids.includes(item.id)) return "picked";
    if (!known) return "quiet";
    if (!freeNow?.has(item.id)) return "taken";
    return fits.includes(item) ? "free" : "quiet";
  };
  const labelOf = (item: FloorItem, tone: ItemTone) =>
    [
      item.name,
      largest > 1 && `for ${item.people}`,
      costOf(item),
      picked.includes(item.id) ? "picked" : tone === "picked" ? "yours" : tone === "taken" ? "taken" : known && "free",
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
  if (open && open.byDay.size === 0) return <Notice>{noFreeTimesMessage(open, tz, locale, open.readAt)}</Notice>;

  const picking = known && slot !== null && picked.length > 0;
  const panelOpen = held !== null || signInFor !== null || booked !== null || picking;
  const lostText = lost.length > 0 ? <p className="text-sm text-dt-held-ink">{`${namesOf(lost)} ${lost.length > 1 ? "are" : "is"} taken then.`}</p> : null;

  return (
    // Room below on a phone, so that a table at the foot of the plan can rise above the sheet.
    <div className={cn("flex flex-col gap-4", panelOpen && "max-lg:pb-[70dvh]")}>
      <div className="flex flex-col gap-3">
        <Strip label="Day">
          {(open ? [...open.byDay.keys(), ...open.full].sort() : []).map((key) =>
            open?.full.has(key) ? (
              <span key={key} className={cn(CHIP, "flex items-center border-dashed border-dt-line-strong font-normal text-dt-ink-3")}>
                {shortDay.format(pickerDateOf(key))} · full
              </span>
            ) : (
              <button key={key} type="button" aria-pressed={key === day} className={chip(key === day)} onClick={() => change(() => setDay(key))}>
                {shortDay.format(pickerDateOf(key))}
              </button>
            )
          )}
        </Strip>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <Strip label="Time">
            {slots.map((s) => {
              const full = known && roomAt(s) === null;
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
              <Button variant="outline" size="icon" className="size-11 sm:size-9" aria-label="More people" onClick={() => change(() => setPeople((p) => Math.min(mostPeople, p + 1)))}>
                <Plus />
              </Button>
            </div>
          ) : null}
        </div>
        {elsewhere ? (
          <p className="flex items-center gap-1 text-xs text-dt-ink-3">
            <Globe className="size-3" />
            Times shown in {tz.replaceAll("_", " ")}
          </p>
        ) : null}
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
                  pressLabel={labelOf(item, tone)}
                  onPress={known && (picked.includes(item.id) || freeNow?.has(item.id)) ? () => toggle(item) : undefined}
                />
              );
            })}
          </FloorSurface>
        </div>

        {panelOpen ? (
          <div className={cn(PHONE_SHEET, "flex flex-col gap-4 lg:rounded-2xl lg:border lg:p-5 lg:shadow-dt-surface")}>
            {held ? (
              <HoldForm
                key={held.holdId}
                hold={hold}
                held={held}
                title={`Holding ${namesOf(held.ids)}${seatsOf(held.ids)}`}
                when={at(held.start)}
                signedIn={signedIn}
                paidByCard={held.ids.some((id) => paidIds.includes(id))}
                autoPayCard={autoPayCard}
                mailOn={mailOn}
                autoFocus={prefill.name === ""}
              />
            ) : signInFor ? (
              <Answer title={namesOf(signInFor.ids)} when={at(signInFor.start)}>
                <p className="text-sm text-dt-ink-2">{SIGN_IN_TO_BOOK}</p>
                <div className="flex gap-2">
                  <Button asChild className="h-11 flex-1 sm:h-9">
                    <a href={signInHref(signInFor.ids[0], { at: signInFor.start, more: signInFor.ids.slice(1) }, under)}>Sign in</a>
                  </Button>
                  <Button variant="ghost" className="h-11 sm:h-9" onClick={hold.letGo}>
                    Back
                  </Button>
                </div>
              </Answer>
            ) : booked ? (
              <Answer title={`${namesOf(booked.ids)} ${booked.ids.length > 1 ? "are" : "is"} yours`} when={at(booked.start)} icon={<CalendarCheck className="size-6 text-dt-accent" />}>
                <BookedNext booked={booked} signedIn={signedIn} onAnother={() => setBooked(null)} />
              </Answer>
            ) : slot ? (
              <Answer title={`${namesOf(picked)}${seatsOf(picked)}`} when={at(slot.start)}>
                {lostText}
                {picked.length === 1 && most > 1 ? <p className="text-sm text-dt-ink-2">Pick more on the plan to book them together.</p> : null}
                <div className="flex gap-2">
                  <Button className="h-11 flex-1 sm:h-9" disabled={hold.pending} onClick={book}>
                    {hold.pending ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : null}
                    {[picked.length > 2 ? `Book all ${picked.length}` : picked.length === 2 ? "Book both" : `Book ${namesOf(picked)}`, totalOf(picked) > 0 && formatPrice(totalOf(picked), place.currency)]
                      .filter(Boolean)
                      .join(", ")}
                  </Button>
                  <Button variant="ghost" className="h-11 sm:h-9" disabled={hold.pending} onClick={() => setPicks([])}>
                    Clear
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
                  {together ? `Room for ${people} at ${together.length} tables` : room ? `${freeCount} free` : "Nothing free for you then"}
                </p>
              </div>
              {lostText}
              {together ? (
                <div className="flex flex-col gap-3">
                  <p className="text-sm text-dt-ink-2">No single table for {people} is free then. Take these, or pick others on the plan.</p>
                  <Button variant="outline" className="h-auto min-h-11 whitespace-normal sm:min-h-9" onClick={() => change(() => pickAll(together.map((i) => i.id)))}>
                    Take {together.map((i) => i.name).join(", ")}
                  </Button>
                </div>
              ) : null}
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
