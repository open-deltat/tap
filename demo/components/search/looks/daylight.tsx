"use client";

import { useState, type CSSProperties } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { clockOf, DAY, type Hours } from "@/components/search/clock";
import { DayStrip, HourMarks } from "@/components/search/day-strip";
import { About, ExampleTag, Heading, Results, type Found, type LookProps } from "@/components/search/result-parts";
import { dayOf, firstFree, freeIn, hrefOf, type Row } from "@/components/search/rows";
import { DayChips, KindField, MoreFilters, NearField, PartsOfDay, SearchButton, SearchFormShell } from "@/components/search/search-parts";
import motion from "@/components/search/search.module.css";
import { css, skyAt, type Daylight as Light } from "@/components/search/sun";
import { useSearch } from "@/components/search/use-search";

// Time is light. The page stands in the light of the hour somebody asks for, at that place on that
// day, and every free time carries its own: morning is pale, an evening table is dark.

const SHOWN = 10;

export function Daylight(props: LookProps) {
  const search = useSearch(props);
  const { form, set, settleHours, light, nowMinute } = search;
  const [looked, setLooked] = useState<number | null>(null);
  const hours: Hours = { from: form.from, to: form.to };
  const minute = looked ?? (hours.from === 0 && hours.to === DAY ? 12 * 60 : hours.from);
  const { high, low } = light?.skyOf(minute) ?? skyAt(30);
  return (
    <main className={cn("relative isolate min-h-full text-white", motion.sky)} style={{ "--sky-high": css(high), "--sky-low": css(low) } as CSSProperties}>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-8 sm:px-6 sm:py-12">
        <div className="flex items-end justify-between gap-4">
          <h1 className="text-[1.75rem] font-semibold tracking-[-0.02em] text-balance sm:text-4xl">Find a free time</h1>
          <p className="text-4xl font-semibold tracking-[-0.04em] tabular-nums sm:text-6xl">{clockOf(minute)}</p>
        </div>
        <SearchFormShell search={search} page={props.page} className="flex flex-col gap-4 rounded-3xl bg-dt-surface p-4 text-dt-ink shadow-dt-float sm:p-6">
          <div className="grid grid-cols-2 gap-3">
            <NearField search={search} />
            <KindField search={search} />
          </div>
          <DayChips search={search} />
          <div>
            <DayStrip hours={hours} onChange={set} onSettle={settleHours} light={light} nowMinute={nowMinute} className="h-20">
              {light ? <SunPath light={light} /> : null}
            </DayStrip>
            <HourMarks nowMinute={nowMinute} />
          </div>
          <PartsOfDay search={search} />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <MoreFilters search={search} />
            <SearchButton pending={search.pending} className="max-sm:w-full" />
          </div>
        </SearchFormShell>
        <Results
          answer={props.answer}
          search={search}
          className="scroll-mt-20"
          waiting={
            <p role="status" className={cn("text-lg", motion.lit)}>
              Looking for free times
            </p>
          }
        >
          {(found) => <Places found={found} hours={hours} light={light} onLook={setLooked} week={form.when === "week"} />}
        </Results>
      </div>
    </main>
  );
}

/** Where the sun is over the day: above the line it is up. */
function SunPath({ light }: { light: Light }) {
  const y = (minute: number) => 50 - (light.altitudeAt(minute) / 90) * 70;
  // Rounded, because server and browser disagree about the last digits of a sine.
  const points = Array.from({ length: 49 }, (_, i) => `${((i * 100) / 48).toFixed(2)},${y(i * 30).toFixed(2)}`).join(" ");
  return (
    <svg aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full">
      <line x1="0" x2="100" y1="50" y2="50" stroke="white" strokeOpacity="0.5" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      <polyline points={points} fill="none" stroke="white" strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Places({ found, hours, light, onLook, week }: { found: Found; hours: Hours; light: Light | null; onLook: (minute: number | null) => void; week: boolean }) {
  return (
    <section className="flex flex-col gap-4">
      <Heading found={found} hours={hours} />
      <ul className="flex flex-col gap-3" onPointerLeave={() => onLook(null)}>
        {found.rows.map((row) => (
          <Place key={row.key} row={row} hours={hours} light={light} onLook={onLook} week={week} />
        ))}
      </ul>
    </section>
  );
}

function Place({ row, hours, light, onLook, week }: { row: Row; hours: Hours; light: Light | null; onLook: (minute: number | null) => void; week: boolean }) {
  const day = dayOf(row, hours);
  if (!day) return null;
  const inHours = freeIn(row, day, hours);
  const times = inHours.length > 0 ? inHours : day.times;
  return (
    <li className="flex flex-col gap-3 rounded-2xl bg-dt-surface p-4 text-dt-ink shadow-dt-surface sm:px-6">
      <div>
        <p className="flex items-center gap-2 text-[15px] font-medium">
          {row.name}
          {row.source.kind === "example" ? <ExampleTag /> : null}
        </p>
        <About row={row} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {week || !firstFree(row, hours) ? <span className="text-sm text-dt-ink-2">{week ? day.label : "Free at another time:"}</span> : null}
        {times.slice(0, SHOWN).map((time) => {
          const { high } = light?.skyOf(time.minute) ?? skyAt(30);
          return (
            <Link
              key={time.at}
              href={hrefOf(row, { day, time })}
              aria-label={`${row.name}, ${day.label} at ${clockOf(time.minute)}`}
              onPointerEnter={() => onLook(time.minute)}
              onFocus={() => onLook(time.minute)}
              onBlur={() => onLook(null)}
              style={{ backgroundColor: css(high) }}
              className="flex h-11 items-center rounded-lg px-3 text-white text-sm font-medium tabular-nums outline-none focus-visible:ring-[3px] focus-visible:ring-dt-accent focus-visible:ring-offset-2"
            >
              {clockOf(time.minute)}
            </Link>
          );
        })}
        {times.length > SHOWN ? <span className="text-sm text-dt-ink-2">and {times.length - SHOWN} more</span> : null}
      </div>
    </li>
  );
}
