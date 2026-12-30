"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { Button } from "@open-deltat/examples/components/ui/button";
import { cn } from "@/lib/utils";
import { ANY_TIME, clockOf, DAY, hoursIn, isAnyTime, type Hours } from "@/components/search/clock";
import { DayStrip, HourMarks } from "@/components/search/day-strip";
import { About, ExampleTag, Heading, PageLink, Results, type Found, type LookProps } from "@/components/search/result-parts";
import { dayOf, firstFree, freeIn, waitOf, type Free, type Row } from "@/components/search/rows";
import { DayChips, KindField, MoreFilters, NearField, PartsOfDay, SearchButton, SearchFormShell } from "@/components/search/search-parts";
import motion from "@/components/search/search.module.css";
import { css, NO_LIGHT, type Daylight } from "@/components/search/sun";
import { useSearch, type Search } from "@/components/search/use-search";

// Until then. What somebody wants to know is how long from now, the Δt itself: the answer is one
// distance in time, drawn as the light and dark that pass before it.

/** How many times of a place are one press away. The rest are on its page. */
const SHOWN = 5;
const MINUTE = 60_000;

const weekday = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short" });

export function UntilThen(props: LookProps) {
  const search = useSearch(props);
  const { form, set, settleHours, light, nowMinute } = search;
  const hours: Hours = { from: form.from, to: form.to };
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-8 overflow-x-clip px-4 py-8 sm:px-6 sm:py-12 lg:grid lg:grid-cols-[22rem_minmax(0,1fr)] lg:gap-16">
      <div className="flex flex-col gap-6">
        <h1 className="text-[1.75rem] leading-tight font-semibold tracking-[-0.02em] text-balance text-dt-ink sm:text-4xl">Find a free time</h1>
        <SearchFormShell search={search} page={props.page} className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-1 lg:gap-4">
            <NearField search={search} />
            <KindField search={search} />
          </div>
          <DayChips search={search} className="lg:grid lg:grid-cols-5 lg:gap-1.5 lg:[&>label]:px-0 lg:[&>label]:text-[13px] lg:[&>label:last-child]:col-span-2" />
          <div>
            <p className="mb-1.5 flex items-baseline justify-between gap-4 text-sm">
              <span className="font-medium text-dt-ink">Time</span>
              <span className="tabular-nums text-dt-ink-2">{hoursIn(hours)}</span>
            </p>
            <DayStrip hours={hours} onChange={set} onSettle={settleHours} light={light} nowMinute={nowMinute} className="h-12" />
            <HourMarks nowMinute={nowMinute} />
            <PartsOfDay search={search} className="mt-2" />
          </div>
          <MoreFilters search={search} className="sm:grid-cols-3" />
          {/* Once it is answered, the next press belongs to a time. */}
          <SearchButton pending={search.pending} quiet={search.answered} />
        </SearchFormShell>
      </div>
      {search.unknownPlace ? null : search.asked ? (
        <Results answer={props.answer} search={search} waiting={<Looking light={light} from={props.now} />} className="scroll-mt-6">
          {(found) => <Answered found={found} hours={hours} light={light} />}
        </Results>
      ) : (
        <Question search={search} hours={hours} now={props.now} />
      )}
    </main>
  );
}

/** How far off the asked hours are, before anybody is asked about them. The form says which hours. */
function Question({ search: { form, day, today, light, minuteNow }, hours, now }: { search: Search; hours: Hours; now: number }) {
  const midnight = now + (Date.parse(day) - Date.parse(today)) - minuteNow * MINUTE;
  const week = form.when === "week";
  const from = week ? now : Math.max(now, midnight + hours.from * MINUTE);
  const to = midnight + (week ? 7 * DAY : hours.to) * MINUTE;
  const says = week ? "The next 7 days" : to <= now ? "These hours are over" : from === now ? "From now on" : `${clockOf(hours.from)} is ${waitOf(from - now)} away`;
  return (
    <div aria-hidden className="flex flex-col gap-4 text-dt-ink-2 max-lg:hidden">
      <p className="text-2xl leading-[2.8125rem] tracking-[-0.02em]">{says}</p>
      {to > now ? (
        <Between now={now} from={from} to={to} midnight={midnight} day={day} light={light} ends={week ? "" : isAnyTime(hours) ? "24:00" : hoursIn(hours)}>
          {week || from === now ? null : <div className="absolute inset-0 rounded-[inherit] border-2 border-[#fff6e0] bg-[#fff6e0]/20" />}
        </Between>
      ) : null}
    </div>
  );
}

/** The minutes go by while somebody reads. */
function useNow(first: number) {
  const [now, setNow] = useState(first);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

interface Offer {
  readonly row: Row;
  /** The time that is offered first, and the others of its day. */
  readonly free: Free;
  readonly others: readonly Free[];
}

function offerOf(row: Row, hours: Hours): Offer[] {
  const day = dayOf(row, hours);
  if (!day) return [];
  const [free, ...others] = (firstFree(row, hours) ? freeIn(row, day, hours) : day.times).map((time): Free => ({ day, time }));
  return free ? [{ row, free, others }] : [];
}

function Answered({ found, hours, light }: { found: Found; hours: Hours; light: Daylight | null }) {
  const now = useNow(found.now);
  const { fits = [], misses = [] } = Object.groupBy(found.rows, (row) => (firstFree(row, hours) ? "fits" : "misses"));
  const soonest = (rows: readonly Row[]) => rows.flatMap((row) => offerOf(row, hours)).sort((a, b) => a.free.time.at - b.free.time.at);
  const [first, ...next] = soonest(fits);
  return (
    <section className="flex flex-col gap-8 text-dt-ink">
      <Heading found={found} hours={hours} />
      {first ? <First {...first} now={now} light={light} /> : null}
      {next.length > 0 ? <Offers offers={next} now={now} /> : null}
      {misses.length > 0 ? (
        <div className="flex flex-col gap-4">
          <h3 className="text-[15px] font-medium text-balance">
            {first ? "Nothing else" : "Nothing"} starts and ends within {hoursIn(hours)}. Free at other times:
          </h3>
          <Offers offers={soonest(misses)} now={now} />
        </div>
      ) : null}
    </section>
  );
}

const Offers = ({ offers, now }: { offers: readonly Offer[]; now: number }) => (
  <ul>
    {offers.map((offer) => (
      <Next key={offer.row.key} {...offer} now={now} />
    ))}
  </ul>
);

/** One place as it stands in the results, for a page that shows what they look like. */
export const OneOffer = ({ row, now }: { row: Row; now: number }) => <Offers offers={offerOf(row, ANY_TIME)} now={now} />;

/** "Try 09:00". A page that only opens on a day is not promised to open at a time. */
const pressTo = (row: Row, { day, time }: Free) =>
  row.page.opens === "day" ? `Open ${day.label}` : `${row.source.kind === "example" ? "Try" : "Take"} ${clockOf(time.minute)}`;

function First({ row, free, others, now, light }: Offer & { now: number; light: Daylight | null }) {
  const { at, minute } = free.time;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <p className="flex flex-wrap items-center gap-x-2 text-lg text-dt-ink-2">
          <span className="font-medium [overflow-wrap:anywhere] text-dt-ink">{row.name}</span>
          {row.source.kind === "example" ? <ExampleTag /> : null}
          <span>
            is free {free.day.label} at {clockOf(minute)}
          </span>
        </p>
        <p className="text-5xl leading-none font-semibold tracking-[-0.035em] sm:text-7xl">
          <span className="text-dt-ink-3">in </span>
          {waitOf(at - now)}
        </p>
      </div>
      <Between now={now} from={at} to={at + row.minutes * MINUTE} midnight={at - minute * MINUTE} day={free.day.key} light={light} ends={clockOf(minute)}>
        <div className={cn("absolute inset-0 bg-[#fff6e0] shadow-[0_0_24px_4px_rgb(255_240_200/0.6)]", motion.lit)} />
      </Between>
      <About row={row} />
      <div className="flex flex-wrap gap-2">
        <Button asChild className="h-11 px-6 text-[15px]">
          <PageLink row={row} free={free} aria-label={`${pressTo(row, free)}, ${row.name}, ${free.day.label}`}>
            {pressTo(row, free)}
            <ArrowRight />
          </PageLink>
        </Button>
        <Others row={row} others={others} />
      </div>
    </div>
  );
}

const TimeButton = ({ row, free, children }: { row: Row; free: Free; children: ReactNode }) => (
  <Button asChild variant="outline" className="h-11 bg-dt-surface px-3.5 text-dt-ink tabular-nums">
    <PageLink row={row} free={free} aria-label={`${row.name}, ${free.day.label} at ${clockOf(free.time.minute)}`}>
      {children}
    </PageLink>
  </Button>
);

function Others({ row, others }: { row: Row; others: readonly Free[] }) {
  if (row.page.opens === "day") return null;
  const later = others[SHOWN - 1];
  return (
    <>
      {others.slice(0, SHOWN - 1).map((free) => (
        <TimeButton key={free.time.at} row={row} free={free}>
          {clockOf(free.time.minute)}
        </TimeButton>
      ))}
      {later ? (
        <Button asChild variant="ghost" className="h-11 px-3 text-dt-ink-2 underline underline-offset-4">
          <PageLink row={row} free={later} aria-label={`${others.length - SHOWN + 1} more at ${row.name}, ${later.day.label}`}>
            {others.length - SHOWN + 1} more
          </PageLink>
        </Button>
      ) : null}
    </>
  );
}

function Next({ row, free, others, now }: Offer & { now: number }) {
  return (
    <li className="flex flex-col gap-3 border-t border-dt-line py-5">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-2 text-[15px] font-medium [overflow-wrap:anywhere]">
            {row.name}
            {row.source.kind === "example" ? <ExampleTag /> : null}
          </p>
          <About row={row} />
        </div>
        <p className="shrink-0 text-right tabular-nums">
          <span className="block text-[15px] font-medium">{free.day.label}</span>
          <span className="block text-[13px] text-dt-ink-2">in {waitOf(free.time.at - now)}</span>
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <TimeButton row={row} free={free}>
          {row.page.opens === "day" ? pressTo(row, free) : clockOf(free.time.minute)}
        </TimeButton>
        <Others row={row} others={others} />
      </div>
    </li>
  );
}

/** The light outside from one moment to another, as so many stops of a gradient. */
const lightBetween = (light: Daylight | null, from: number, to: number): string =>
  `linear-gradient(to right, ${Array.from({ length: 97 }, (_, i) => css((light?.skyWhen(from + ((to - from) * i) / 96) ?? NO_LIGHT).low)).join(", ")})`;

interface BetweenProps {
  readonly now: number;
  /** The time at its end, which `children` draw. */
  readonly from: number;
  readonly to: number;
  /** When the day of that time begins there, and which day it is. */
  readonly midnight: number;
  readonly day: string;
  readonly light: Daylight | null;
  readonly ends: string;
  readonly children: ReactNode;
}

/** All that passes between now and a time to come. */
function Between({ now, from, to, midnight, day, light, ends, children }: BetweenProps) {
  const along = (ms: number) => ((ms - now) / (to - now)) * 100;
  const midnights = Array.from({ length: 16 }, (_, i) => (i - 8) * DAY * MINUTE).filter((off) => midnight + off > now && midnight + off < from + (from === now ? to - now : 0));
  // A word needs about a tenth of the width, on a phone too.
  const named = midnights.filter((off) => along(midnight + off) > 10 && along(midnight + off) < Math.min(along(from) || 100, 100 - 2 * ends.length) - 10);
  return (
    <div aria-hidden>
      <div className={cn("relative h-12 overflow-hidden rounded-xl", motion.passing)} style={{ backgroundImage: lightBetween(light, now, to) }}>
        {midnights.map((off) => (
          <div key={off} className="absolute inset-y-0 w-px bg-white/30" style={{ left: `${along(midnight + off)}%` }} />
        ))}
        <div className="absolute inset-y-0 right-0 rounded-r-xl after:absolute after:inset-0 after:rounded-r-xl after:shadow-[inset_0_0_0_1px_rgb(10_10_15/0.2)]" style={{ left: `min(${along(from)}%, 100% - 0.5rem)` }}>
          {children}
        </div>
      </div>
      <div className="relative mt-1 h-5 text-xs tabular-nums text-dt-ink-2">
        <span>now</span>
        {/* Each day is named where it begins. */}
        {named.map((off) => (
          <span key={off} className="absolute text-dt-ink-3" style={{ left: `${along(midnight + off)}%` }}>
            {weekday.format(Date.parse(day) + off)}
          </span>
        ))}
        <span className="absolute font-medium whitespace-nowrap text-dt-ink" style={{ left: `min(${along(from)}%, 100% - ${ends.length * 0.45}rem)` }}>
          {ends}
        </span>
      </div>
    </div>
  );
}

/** Nobody has answered yet: the search goes on into the coming day, slower the longer it takes. */
function Looking({ light, from }: { light: Daylight | null; from: number }) {
  return (
    <div role="status" className={cn("flex flex-col gap-4 lg:pt-20", motion.lit)}>
      <p className="text-lg text-dt-ink-2">Looking for the first free time</p>
      <p aria-hidden className="text-5xl leading-none font-semibold tracking-[-0.035em] text-dt-ink-3 sm:text-7xl">
        in …
      </p>
      <div aria-hidden className={cn("h-12 rounded-xl", motion.reaching)} style={{ backgroundImage: lightBetween(light, from, from + DAY * MINUTE) }} />
    </div>
  );
}
