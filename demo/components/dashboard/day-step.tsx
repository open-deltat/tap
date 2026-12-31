import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@open-deltat/examples/components/ui/button";
import { dayKeyIn, pickerDateOf, type DayKey } from "@/components/booking/open-days";
import { useLocale } from "@/lib/use-locale";

/** The day that is shown, and the ones beside it. */
export function DayStep({ day, now, timezone, onStep }: { day: DayKey; now: number; timezone: string; onStep: (days: number) => void }) {
  const label = new Intl.DateTimeFormat(useLocale(), { weekday: "long", day: "numeric", month: "long" }).format(pickerDateOf(day));
  return (
    <div className="flex items-center gap-1">
      <Button variant="ghost" size="icon" className="max-sm:size-11" onClick={() => onStep(-1)} aria-label="Previous day">
        <ChevronLeft />
      </Button>
      <span className="min-w-44 text-center text-sm font-medium" aria-live="polite">
        {day === dayKeyIn(now, timezone) ? "Today, " : ""}
        {label}
      </span>
      <Button variant="ghost" size="icon" className="max-sm:size-11" onClick={() => onStep(1)} aria-label="Next day">
        <ChevronRight />
      </Button>
    </div>
  );
}
