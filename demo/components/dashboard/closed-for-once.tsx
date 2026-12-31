"use client";

import { useState, useTransition } from "react";
import { Loader2 } from "lucide-react";
import { closeForOnce, openAgain } from "@open-deltat/examples/actions/my-bookables";
import { Button } from "@open-deltat/examples/components/ui/button";
import { Label } from "@open-deltat/examples/components/ui/label";
import { Picker } from "@open-deltat/examples/components/ui/picker";
import type { ClosedTime } from "@open-deltat/examples/lib/closed-times";
import { clockOf, closeAt, closingTimes, hoursOf, openAt, openingTimes, timeOptions, type DayHours } from "@open-deltat/examples/lib/day-hours";
import { dayKeyIn } from "@/components/booking/open-days";
import { useLocale } from "@/lib/use-locale";

// Closing for once, without touching the weekly hours or the plan (closed-times.ts).

type Span = { start: number; end: number };
export const during = (a: Span, b: Span) => a.start < b.end && a.end > b.start;

const LUNCH = { from: 12 * 60, to: 13 * 60 };
const NEXT_DAY = "The next morning";

const NO_ANSWER ={ ok: false, error: "No answer, so it may not have worked. Look again, then try once more." } as const;

export function ClosedForOnce({
  calendarId,
  timezone,
  item,
  day,
  time,
  closed,
  onChanged,
}: {
  calendarId: string;
  timezone: string;
  /** One table or seat, or null for everything. */
  item: { id: string; name: string } | null;
  day: string;
  /** The time shown, which can be closed by itself. Without one, hours are typed in. */
  time: Span | null;
  /** What is closed for once on the calendar and its tables. */
  closed: readonly ClosedTime[];
  onChanged: () => Promise<void> | void;
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [typing, setTyping] = useState(false);
  // A day by itself, so that these two times behave as the weekly hours do.
  const [hours, setHours] = useState<DayHours>({ 0: [LUNCH] });
  const { from, to } = hoursOf(hours, 0)[0] ?? LUNCH;
  const span = { from: clockOf(from), to: clockOf(to) };
  const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: timezone });
  const date = new Intl.DateTimeFormat(useLocale(), { weekday: "short", day: "numeric", month: "short", timeZone: timezone });

  const run = (work: () => Promise<{ ok: true } | { ok: false; error: string }>) =>
    start(async () => {
      const result = await work().catch(() => NO_ANSWER);
      setError(result.ok ? null : result.error);
      if (result.ok) setTyping(false);
      await onChanged();
    });
  const close = (span: { from: string; to: string } | null) => run(() => closeForOnce(calendarId, { items: item && [item.id], fromDay: day, toDay: day, hours: span }));

  const shown = closed.filter((c) => (time ? during(c, time) : dayKeyIn(c.start, timezone) <= day && dayKeyIn(c.end - 1, timezone) >= day));
  const own = shown.filter((c) => c.resourceId === (item?.id ?? calendarId));
  const withAll = item !== null && shown.some((c) => c.resourceId === calendarId);
  const what = item ? `${item.name} ` : "";
  const describe = (c: ClosedTime) =>
    c.end - c.start < 86_400_000 * 0.9
      ? `${clock.format(c.start)} to ${clock.format(c.end)}`
      : dayKeyIn(c.start, timezone) === dayKeyIn(c.end - 12 * 3_600_000, timezone)
        ? "all day"
        : `${date.format(c.start)} to ${date.format(c.end - 12 * 3_600_000)}`;
  /** With the time shown closed, or all of the day, there is nothing left to close. */
  const shut = shown.some((c) => (c.resourceId === calendarId || c.resourceId === item?.id) && (time !== null || (c.end - c.start > 86_400_000 * 0.9 && dayKeyIn(c.end, timezone) > day)));
  const button = { variant: "outline", size: "sm", className: "max-sm:h-11", disabled: pending } as const;

  return (
    <div className="flex flex-col gap-3 text-sm">
      {withAll ? <p className="text-dt-ink-2">Everything is closed then.</p> : null}
      {own.map((c) => (
        <div key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <p className="font-medium tabular-nums text-dt-ink">Closed {describe(c)}</p>
          <Button {...button} onClick={() => run(() => openAgain(calendarId, c.id))}>
            Open again
          </Button>
        </div>
      ))}
      {shut ? null : (
        <div className="flex flex-wrap items-center gap-2">
          {time ? (
            <Button {...button} onClick={() => close({ from: clock.format(time.start), to: clock.format(time.end) })}>
              Close {what}at {clock.format(time.start)}
            </Button>
          ) : typing ? null : (
            <Button {...button} onClick={() => setTyping(true)}>
              Close some hours
            </Button>
          )}
          {typing ? null : (
            <Button {...button} onClick={() => close(null)}>
              Close {what}all day
            </Button>
          )}
          {pending ? <Loader2 className="size-4 animate-spin text-dt-ink-3 motion-reduce:animate-none" aria-label="Saving" /> : null}
        </div>
      )}
      {typing && !shut ? (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            close(span);
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="close-from">From</Label>
            <Picker id="close-from" value={from} options={timeOptions(openingTimes(hours, 0, 0), NEXT_DAY)} onChange={(at) => setHours(openAt(hours, 0, 0, at))} className="w-28 sm:h-9" />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="close-to">To</Label>
            <Picker id="close-to" value={to} options={timeOptions(closingTimes(hours, 0, 0), NEXT_DAY)} onChange={(at) => setHours(closeAt(hours, 0, 0, at))} className="w-28 sm:h-9" />
          </div>
          <Button type="submit" className="h-11 sm:h-9" disabled={pending}>
            Close {span.from} to {span.to}
          </Button>
          <Button type="button" variant="ghost" className="h-11 sm:h-9" onClick={() => setTyping(false)}>
            Keep it open
          </Button>
        </form>
      ) : null}
      {error ? (
        <p role="alert" className="max-w-prose text-pretty text-dt-held-ink">
          {error}
        </p>
      ) : null}
    </div>
  );
}
