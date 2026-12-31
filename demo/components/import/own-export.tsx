import { DEFAULT_RULES } from "@open-deltat/examples/lib/booking-rules";
import { formatMoney } from "@open-deltat/examples/lib/money";
import type { OwnSummary } from "@open-deltat/examples/lib/import/understand";
import { PANEL, count } from "./controls";
import { Lines } from "./lines";
import { sayWeek } from "./say-week";

/** An export of ours says everything itself, so there is nothing to put right, only to look at. */
export function OwnExport({ summary: s }: { summary: OwnSummary }) {
  return (
    <div className="flex flex-col gap-6">
      <section className={PANEL}>
        <div className="px-5 pt-6 pb-5 sm:px-6">
          <h2 className="text-[1.75rem] font-semibold tracking-[-0.02em] tabular-nums text-dt-ink">
            {count(s.calendars.length, "calendar")}, {s.bookings === 0 ? "no bookings ahead" : `${count(s.bookings, "booking")} ahead`}
          </h2>
          <p className="mt-1 text-[14.5px] leading-relaxed text-dt-ink-2">An export from Δt. All of this comes along as it was, and you can change it afterwards.</p>
        </div>
        <ul>
          {s.calendars.map((c) => (
            <li key={c.id} className="border-t border-dt-line px-5 py-4 sm:px-6">
              <h3 className="flex flex-wrap items-baseline justify-between gap-x-4 text-[15px] font-semibold text-dt-ink">
                <span className="min-w-0 [overflow-wrap:anywhere]">{c.name}</span>
                <span className="text-[14px] font-normal tabular-nums text-dt-ink-2">{count(c.bookings, "booking")}</span>
              </h3>
              <p className="mt-1 text-[14.5px] leading-relaxed text-dt-ink-2">
                {sayWeek(c.week)} ({c.zone.replaceAll("_", " ")})
              </p>
              <p className="text-[14.5px] leading-relaxed text-dt-ink-2">
                {[
                  `${c.slotMinutes} minutes`,
                  c.price === null ? "free" : formatMoney(c.price.cents, c.price.currency),
                  c.tables > 0 && count(c.tables, "place on the plan", "places on the plan"),
                  c.people.length > 0 && `people pick ${c.people.join(", ")} or anyone`,
                  c.capacity > 1 && `${c.capacity} at the same time`,
                  c.bufferMinutes > 0 && `${c.bufferMinutes} minutes kept free after each`,
                  c.closed > 0 && `closed ${count(c.closed, "time")}`,
                  c.takesMeetingRequests === "when_soon" ? "you approve what starts soon" : c.takesMeetingRequests && "you approve each meeting",
                  JSON.stringify(c.rules) !== JSON.stringify(DEFAULT_RULES) && "your booking rules",
                  c.isInSearch && "in the search",
                ]
                  .filter((said) => said !== false)
                  .join(", ")}
              </p>
            </li>
          ))}
        </ul>
      </section>

      {s.overlaps.count > 0 ? (
        <section className="rounded-3xl border border-dt-held/40 bg-dt-held-soft px-5 py-5 text-[14.5px] leading-relaxed text-dt-held-ink sm:px-6">
          {count(s.overlaps.count, "booking")} {s.overlaps.count === 1 ? "is" : "are"} at a time already taken by another, as before. You see both names.
          <Lines list={s.overlaps} />
        </section>
      ) : null}

      {s.over.count > 0 ? (
        <p className="px-1 text-[14.5px] leading-relaxed text-dt-ink-2">
          {count(s.over.count, "booking")} {s.over.count === 1 ? "is" : "are"} over already, so left out.
        </p>
      ) : null}
    </div>
  );
}
