import { weekLines } from "@open-deltat/examples/lib/weekly-hours";
import type { WeekHours } from "@open-deltat/examples/builder/schedule";

/** Weekly hours, a line for the days that share them. No line breaks inside a range. */
export const WeekLines = ({ week }: { week: WeekHours }) =>
  weekLines(week).map((line) => (
    <span key={line} className="block tabular-nums">
      {line.replaceAll(" to ", "\u00a0to\u00a0")}
    </span>
  ));
