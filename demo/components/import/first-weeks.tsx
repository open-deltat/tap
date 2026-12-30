import { ChevronDown } from "lucide-react";
import type { FirstWeeks as Weeks } from "@open-deltat/examples/lib/import/first-weeks";
import { count } from "./controls";
import { Lines } from "./lines";

/** Of more rooms than this only the first is unfolded. The others show their total. */
const FEW_ROOMS = 3;

// The check a person can do with both calendars side by side. What is unlike the rest comes first,
// because nobody finds a lesson of two minutes in a list of two hundred.
export function FirstWeeks({ weeks: w }: { weeks: Weeks }) {
  if (w.from === null) return null;
  const lists = [
    { list: w.short, says: "shorter than 10 minutes" },
    { list: w.long, says: `more than four times as long as usual${w.usual === null ? "" : ` (usual is ${w.usual})`}` },
    { list: w.night, says: "starting between 23:00 and 06:00" },
    { list: w.wholeDays, says: "for whole days" },
  ].filter(({ list }) => list.count > 0);
  return (
    <div className="flex flex-col gap-4 text-dt-ink">
      <p className="text-[14.5px] leading-relaxed text-dt-ink-2">Put your old calendar beside this. The two weeks from {w.from} should say the same in both.</p>
      {lists.length + w.quiet.length > 0 ? (
        <div className="rounded-2xl border border-dt-held/40 bg-dt-held-soft px-4 py-3 text-[14.5px] leading-relaxed text-dt-held-ink">
          <h4 className="font-semibold">This stands out. Is it right?</h4>
          <ul className="mt-1 flex flex-col gap-3">
            {lists.map(({ list, says }) => (
              <li key={says}>
                {list.count.toLocaleString("en")} {says}
                <Lines list={list} />
              </li>
            ))}
            {w.quiet.map((q) => (
              <li key={q.name} className="[overflow-wrap:anywhere]">
                {q.name} has {count(q.bookings, "booking")}, the others about {q.others.toLocaleString("en")}.
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="flex flex-col">
        {w.rooms.map((room, i) => (
          <details key={room.name} open={i === 0 || w.rooms.length <= FEW_ROOMS} className="group">
            <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 border-t border-dt-line text-[14.5px] font-medium [&::-webkit-details-marker]:hidden">
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {room.name ?? "Day by day"}, <span className="tabular-nums">{count(room.days.reduce((n, d) => n + d.bookings, 0), "booking")}</span>
              </span>
              <ChevronDown className="size-4.5 shrink-0 text-dt-ink-3 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
            </summary>
            <table className="mb-3 w-full text-left text-[14px] leading-snug tabular-nums">
              <thead className="sr-only">
                <tr>
                  <th>Day</th>
                  <th>From the first start to the last end</th>
                  <th>Bookings</th>
                </tr>
              </thead>
              <tbody>
                {room.days.map((d) => (
                  <tr key={d.day} className={d.hours === null ? "text-dt-ink-3" : undefined}>
                    <td className="py-1.5 pr-3">{d.day}</td>
                    <td className="py-1.5 pr-3">{d.hours ?? "nothing"}</td>
                    <td className="py-1.5 text-right">{d.bookings === 0 ? null : d.bookings.toLocaleString("en")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        ))}
      </div>
    </div>
  );
}
