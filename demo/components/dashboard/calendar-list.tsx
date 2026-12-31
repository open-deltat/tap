import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { CopyLink } from "./copy-link";

// The signed-in owner's calendars, one row each: the name opens its management page, what tells it
// apart and any meeting requests waiting sit under it, and its booking page is one click away.

export interface CalendarRow {
  id: string;
  name: string;
  about: string;
  /** The booking page's full address, to send to guests. Null where nobody else can open it. */
  link: string | null;
  /** Requests waiting for an answer; null for a calendar that books directly. */
  waiting: number | null;
  /** False while its owner still takes bookings in the calendar it came from. */
  open: boolean;
  /** Made for somebody else and closed until its owner opens it. `open` is false then too. */
  prepared: boolean;
}

const waitingLabel = (n: number) => (n === 0 ? "No requests waiting" : `${n} ${n === 1 ? "request" : "requests"} waiting`);

export function CalendarList({ calendars }: { calendars: readonly CalendarRow[] }) {
  return (
    <ul className="overflow-hidden rounded-3xl border border-dt-line bg-dt-surface shadow-dt-surface">
      {calendars.map((c, i) => (
        <li key={c.id} className={i > 0 ? "border-t border-dt-line" : undefined}>
          <div className="flex flex-col px-5 pt-3 pb-1 sm:flex-row sm:items-center sm:gap-5 sm:px-6 sm:py-3">
            <Link href={`/dashboard/c/${c.id}`} className="group min-w-0 flex-1 py-1">
              <span className="block truncate text-[15px] font-medium text-dt-ink underline-offset-4 group-hover:underline">{c.name}</span>
              <span className="mt-0.5 block text-[13px] text-dt-ink-3">
                {c.about}
                {c.waiting === null ? null : (
                  <>
                    {" · "}
                    <span className={c.waiting > 0 ? "font-medium text-dt-ink" : undefined}>{waitingLabel(c.waiting)}</span>
                  </>
                )}
              </span>
            </Link>
            <div className="flex shrink-0 items-center gap-5">
              {c.link ? <CopyLink url={c.link} name={c.name} /> : null}
              <Link
                href={`/b/${c.id}`}
                className="inline-flex min-h-11 items-center gap-1 text-[13.5px] font-medium text-dt-ink-2 transition-colors hover:text-dt-ink sm:min-h-9"
              >
                {c.link ? "Booking page" : "What guests see"}
                <ArrowUpRight className="size-3.5" />
              </Link>
            </div>
          </div>
          {c.open ? null : (
            <p className="flex flex-wrap items-center gap-x-4 px-5 pb-3 text-[14px] leading-relaxed text-dt-held-ink sm:px-6">
              {c.prepared ? "Nobody can book here yet." : "Nobody can book here yet. People still book in your old calendar."}
              <Link href={`/dashboard/c/${c.id}${c.prepared ? "" : "#switch-over"}`} className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">
                {c.prepared ? "See what comes next" : "Switch over"}
              </Link>
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}
