"use client";

import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { clockOf, DAY, hoursIn, type Hours } from "@/components/search/clock";
import { at, DayStrip, HourMarks, Now, Sky } from "@/components/search/day-strip";
import { About, ExampleTag, Heading, Results, RowLink, type Found, type LookProps } from "@/components/search/result-parts";
import { dayOf, firstFree, freeIn, stretches, type Row } from "@/components/search/rows";
import { DayChips, KindField, MoreFilters, NearField, PartsOfDay, SearchButton, SearchFormShell } from "@/components/search/search-parts";
import motion from "@/components/search/search.module.css";
import type { Daylight } from "@/components/search/sun";
import { useSearch } from "@/components/search/use-search";

// One day, one line. The question and every answer lie on the same day from midnight to midnight, under
// the light it has at that place: the hours somebody asks for are a window in it, and the free time of
// each place is a light that is on.

/** The strip and every lane under it share these columns, so that a minute is in one place on the page. */
const COLUMNS = "sm:grid sm:grid-cols-[16rem_minmax(0,1fr)] sm:gap-x-6";
/** The second of them, for what lies behind all lanes at once. */
const DAY_COLUMN = "max-sm:hidden inset-y-0 right-0 left-[17.5rem]";

const longDay = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" });

interface DayAsked {
  readonly hours: Hours;
  readonly light: Daylight | null;
  readonly nowMinute: number | null;
  readonly week: boolean;
}

export function OneLine(props: LookProps) {
  const search = useSearch(props);
  const { form, set, settleHours, light, day, nowMinute } = search;
  const asked: DayAsked = { hours: { from: form.from, to: form.to }, light, nowMinute, week: form.when === "week" };
  const { hours } = asked;
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-7 px-4 py-8 sm:px-6 sm:py-12">
      <h1 className="text-[1.75rem] font-semibold tracking-[-0.02em] text-balance text-dt-ink sm:text-4xl">Find a free time</h1>
      <SearchFormShell search={search} page={props.page} className="flex flex-col gap-5">
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-start">
          <div className="grid grid-cols-2 gap-3">
            <NearField search={search} />
            <KindField search={search} />
          </div>
          <MoreFilters search={search} />
          <SearchButton pending={search.pending} className="mt-5 max-sm:hidden" />
        </div>
        <DayChips search={search} />
        <div className={COLUMNS}>
          <p className="flex justify-between gap-2 text-sm text-dt-ink-2 max-sm:items-baseline sm:mt-9 sm:h-16 sm:flex-col sm:justify-center sm:gap-0">
            <span>{asked.week ? "Any of the next 7 days" : longDay.format(Date.parse(day))}</span>
            <span className="text-lg font-medium tabular-nums text-dt-ink">{hoursIn(hours)}</span>
          </p>
          <div>
            <PartsOfDay search={search} />
            <DayStrip hours={hours} onChange={set} onSettle={settleHours} light={light} nowMinute={nowMinute} className="h-16" />
            <HourMarks nowMinute={nowMinute} />
          </div>
        </div>
        <SearchButton pending={search.pending} className="sm:hidden" />
      </SearchFormShell>
      {/* Taken there on a phone, the day that was asked for stays in sight above its answers. */}
      <Results answer={props.answer} search={search} waiting={<Looking {...asked} />} className="scroll-mt-66">
        {(found) => <Lanes found={found} {...asked} />}
      </Results>
    </main>
  );
}

function Lanes({ found, ...asked }: DayAsked & { found: Found }) {
  return (
    <section className="flex flex-col gap-4 text-dt-ink">
      <Heading found={found} hours={asked.hours} />
      <div className="relative">
        <Sky {...asked} className={cn(DAY_COLUMN, "rounded-xl")} />
        <ul className="relative">
          {found.rows.map((row) => (
            <Lane key={row.key} row={row} {...asked} />
          ))}
        </ul>
      </div>
    </section>
  );
}

function Lane({ row, hours, light, nowMinute, week }: DayAsked & { row: Row }) {
  const day = dayOf(row, hours);
  const free = firstFree(row, hours);
  const [other] = day?.times ?? [];
  const opens = free ?? (day && other ? { day, time: other } : null);
  if (!day || !opens) return null;
  const { minute } = opens.time;
  const late = minute > DAY * 0.8;
  return (
    <li className={cn("group relative rounded-xl has-[a:focus-visible]:ring-[3px] has-[a:focus-visible]:ring-dt-accent", COLUMNS)}>
      <div className="flex flex-col justify-center gap-0.5 py-3 transition-colors sm:border-t sm:border-dt-line sm:group-first:border-transparent sm:group-hover:bg-dt-surface sm:group-hover:shadow-[-0.75rem_0_0_var(--dt-surface),1.5rem_0_0_var(--dt-surface)]">
        <p className="flex flex-wrap items-center gap-x-2 text-[15px]">
          <RowLink row={row} free={opens} />
          {row.source.kind === "example" ? <ExampleTag /> : null}
        </p>
        <About row={row} />
      </div>
      <div className="relative h-20 max-sm:mb-4 sm:h-auto sm:min-h-20 sm:border-t sm:border-white/20 sm:group-first:border-transparent">
        <Sky light={light} hours={hours} className="inset-0 rounded-xl sm:hidden" />
        {nowMinute !== null && !week ? <Now minute={nowMinute} /> : null}
        {stretches(day.times, row.minutes).map((s) => (
          <Stretch key={s.from} {...s} className="bg-white/25" />
        ))}
        {stretches(freeIn(row, day, hours), row.minutes).map((s) => (
          <Stretch key={s.from} {...s} className={cn("bg-[#fff6e0] shadow-[0_0_22px_2px_rgb(255_240_200/0.55)]", motion.lit)} />
        ))}
        {/* The hand: it comes from where the asked hours begin and stops at the first free moment. */}
        <div className={cn("pointer-events-none absolute inset-0", free && motion.found)} style={{ "--from": at(hours.from - minute) } as CSSProperties}>
          <div className={cn("absolute top-2.5 bottom-2 w-0.5", free ? "bg-[#fff6e0]" : "bg-white/60")} style={{ left: at(minute) }} />
          <span
            style={late ? { right: at(DAY - minute) } : { left: at(minute) }}
            className={cn(
              "absolute top-2 px-1.5 text-[15px] leading-6 font-semibold whitespace-nowrap tabular-nums",
              free ? "bg-[#fff6e0] text-[#0a0a0f]" : "bg-[#07091a]/70 text-white",
              late ? "rounded-l-md" : "rounded-r-md"
            )}
          >
            {week ? `${day.label}, ` : null}
            {clockOf(minute)}
          </span>
        </div>
      </div>
    </li>
  );
}

const Stretch = ({ from, to, className }: Hours & { className: string }) => (
  <div className={cn("absolute bottom-3 h-6 rounded-sm", className)} style={{ left: at(from), width: at(to - from) }} />
);

/** Nobody has answered yet: a hand goes through the asked hours, slower the longer it takes. */
function Looking({ hours, light }: DayAsked) {
  return (
    <div role="status" aria-label="Looking for free times" className="relative h-80 sm:mt-16">
      <div className={cn("absolute max-sm:inset-x-0 max-sm:top-16 max-sm:h-20 sm:inset-y-0 sm:right-0 sm:left-[17.5rem]")}>
        <Sky light={light} hours={hours} className="inset-0 rounded-xl" />
        <div className="absolute inset-y-0 overflow-hidden" style={{ left: at(hours.from), right: at(DAY - hours.to) }}>
          <div className={cn("absolute inset-0", motion.looking)}>
            <div className="absolute inset-y-0 left-0 w-[3px] bg-[#fff6e0] shadow-[0_0_18px_4px_rgb(255_240_200/0.7)]" />
          </div>
        </div>
      </div>
    </div>
  );
}
