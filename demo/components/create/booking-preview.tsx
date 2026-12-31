"use client";

import { useMemo, useState } from "react";
import { offeredTimes } from "@open-deltat/examples/lib/offered-times";
import type { StartingPoint } from "@open-deltat/examples/lib/starting-points";
import { Calendar } from "@open-deltat/examples/components/ui/calendar";
import type { WeekHours } from "@open-deltat/examples/builder/schedule";
import type { Who } from "@/components/booking/list-days";
import { WhoPicker } from "@/components/booking/who-picker";
import { dayKeyIn, keyOfPickerDate, pickerDateOf, type DayKey } from "@/components/booking/open-days";
import { formatPrice } from "@/components/booking/price";
import { FloorSurface, ItemShape, MarkShape } from "@/components/floor/floor-drawing";
import { useLocale } from "@/lib/use-locale";
import { priceCentsOf, type Settings } from "./draft";

// The booking page as it will be, from what is in the form right now: the same month, times and room
// drawing, worked out in the browser. Nothing can be booked on it, because there is no calendar yet.

const DAY_MS = 86_400_000;
const plusDays = (day: DayKey, days: number): DayKey => new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);
const weekdayOf = (day: DayKey) => new Date(day).getUTCDay();

export function BookingPreview({
  address,
  horizonDays,
  name,
  timezone,
  settings,
  plan,
}: {
  address: string;
  horizonDays: number;
  name: string;
  timezone: string;
  settings: Settings;
  plan: StartingPoint["plan"];
}) {
  const { slotMinutes, week, currency, asksFirst, people } = settings;
  // Not a number while it is being typed: the preview then shows the times without a break.
  const turnoverMinutes = Number(settings.freeAfter) || 0;
  const priceCents = priceCentsOf(settings);
  const [now] = useState(() => Date.now());
  const today = dayKeyIn(now, timezone);
  const [picked, setPicked] = useState<DayKey | null>(null);

  const [wanted, setWanted] = useState<Who>(null);
  /** Null for anybody, and once they are taken off the list. */
  const who = people?.some((p) => p.key === wanted) ? wanted : null;

  const nextDays = useMemo(() => Array.from({ length: 7 }, (_, i) => plusDays(today, i + 1)), [today]);
  // The week repeats, so its seven days say which days of the month are open. By who is picked: each
  // on the list, and under null anybody, or the calendar itself.
  const timesOf = useMemo(() => {
    const inWeek = (own: WeekHours) => new Map(nextDays.map((day) => [weekdayOf(day), offeredTimes({ week: own, timezone, slotMinutes, turnoverMinutes, fromDay: day, toDay: day })]));
    const each = (people ?? []).map((p) => [p.key, inWeek(p.week ?? week)] as const);
    const anybody = new Map(
      nextDays.map(weekdayOf).map((dow) => [dow, [...new Map(each.flatMap(([, times]) => (times.get(dow) ?? []).map((t) => [t.start, t]))).values()].sort((a, b) => a.start - b.start)])
    );
    return new Map<Who, ReturnType<typeof inWeek>>([[null, people ? anybody : inWeek(week)], ...each]);
  }, [nextDays, week, people, timezone, slotMinutes, turnoverMinutes]);
  const byWeekday = timesOf.get(who);
  const isOpen = (day: DayKey) => (byWeekday?.get(weekdayOf(day))?.length ?? 0) > 0;

  const first = nextDays.find(isOpen) ?? null;
  const day = picked !== null && isOpen(picked) ? picked : first;
  const times = day ? (byWeekday?.get(weekdayOf(day)) ?? []) : [];

  const locale = useLocale();
  const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: plan ? "h23" : undefined, timeZone: timezone });
  const longDay = new Intl.DateTimeFormat(locale, { weekday: "long", month: "long", day: "numeric" });
  const shortDay = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short" });
  const nextOf = (one: Who): string => {
    const on = nextDays.find((d) => (timesOf.get(one)?.get(weekdayOf(d))?.length ?? 0) > 0);
    const start = on && timesOf.get(one)?.get(weekdayOf(on))?.[0]?.start;
    if (!on || !start) return "nothing free";
    return `Next: ${on === nextDays[0] ? "tomorrow" : shortDay.format(pickerDateOf(on))}, ${clock.format(start)}`;
  };
  // A table that costs nothing goes without saying, as on the page itself.
  const facts = [`${slotMinutes} min`, plan && !priceCents ? null : formatPrice(priceCents, currency), asksFirst ? "You confirm each one" : null];

  return (
    <section aria-label="Your booking page" className="overflow-hidden rounded-3xl border border-dt-line bg-dt-surface shadow-dt-surface">
      <p className="truncate border-b border-dt-line bg-dt-sunken px-5 py-2.5 text-center text-[12.5px] text-dt-ink-3">Preview of {address}</p>
      <div className="flex flex-col gap-4 p-5">
        <div>
          <p className={`text-xl font-semibold tracking-tight text-balance [overflow-wrap:anywhere] ${name.trim() ? "text-dt-ink" : "text-dt-ink-3"}`}>{name.trim() || "Your calendar's name"}</p>
          <p className="mt-0.5 text-sm text-dt-ink-2">
            {facts.filter(Boolean).join(" · ")}
          </p>
        </div>
        {people ? (
          <WhoPicker
            choices={[
              { who: null, name: "No preference", about: null, next: nextOf(null) },
              ...people.map((p) => ({ who: p.key, name: p.name.trim() || "No name yet", about: null, next: nextOf(p.key) })),
            ]}
            chosen={who}
            disabled={false}
            onChoose={setWanted}
          />
        ) : null}
        {day === null ? (
          <p className="py-10 text-center text-sm text-dt-ink-2">No times yet. Open at least one day.</p>
        ) : plan ? (
          <>
            <div className="flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none]">
              <span className="mr-1 shrink-0 text-sm font-medium text-dt-ink">{longDay.format(pickerDateOf(day))}</span>
              {times.map((t, i) => (
                <span
                  key={t.start}
                  className={`shrink-0 rounded-full border px-3 py-1.5 text-[13px] font-medium tabular-nums ${i === 0 ? "border-transparent bg-dt-ink text-dt-on-ink" : "border-dt-line text-dt-ink-2"}`}
                >
                  {clock.format(t.start)}
                </span>
              ))}
            </div>
            <FloorSurface room={plan} drawn={plan} label="The plan people pick from">
              {plan.marks.map((mark, i) => (
                <MarkShape key={i} mark={mark} />
              ))}
              {plan.items.map((item) => (
                <ItemShape key={item.id} item={item} tone="free" pressLabel={item.name} />
              ))}
            </FloorSurface>
          </>
        ) : (
          <div className="grid gap-4 xl:grid-cols-[auto_1fr]">
            <Calendar
              mode="single"
              selected={pickerDateOf(day)}
              onSelect={(d) => d && setPicked(keyOfPickerDate(d))}
              today={pickerDateOf(today)}
              startMonth={pickerDateOf(today)}
              endMonth={pickerDateOf(plusDays(today, horizonDays))}
              disabled={(d) => keyOfPickerDate(d) < today || !isOpen(keyOfPickerDate(d))}
              className="mx-auto bg-transparent p-0"
            />
            <div className="min-w-0">
              <p className="mb-2 text-sm font-medium text-dt-ink">{longDay.format(pickerDateOf(day))}</p>
              <ul className="grid max-h-72 grid-cols-3 gap-2 overflow-y-auto pr-1 xl:grid-cols-2">
                {times.map((t) => (
                  <li key={t.start} className="rounded-md border border-dt-line px-3 py-2 text-center text-sm font-medium tabular-nums text-dt-ink">
                    {clock.format(t.start)}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
