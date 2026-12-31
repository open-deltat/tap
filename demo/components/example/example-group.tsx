import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { CLOSED_EVENING, LARGE_PARTY, type When } from "@open-deltat/examples/lib/example-business";
import { exampleEnds, exampleTime } from "@open-deltat/examples/lib/example-service";
import type { BookableRecord } from "@open-deltat/examples/lib/public-bookables";
import { MCP_URL } from "@/components/connect-agent";
import { answerTask } from "@/components/create/agent-message";
import { AgentMessage } from "@/components/create/agent-message-block";
import { CalendarList, type CalendarRow } from "@/components/dashboard/calendar-list";
import { RemoveExample } from "./remove-example";

interface Sight {
  readonly label: string;
  readonly href: string;
}

const pageOf = ({ id }: BookableRecord) => `/dashboard/c/${id}`;
const bookingsAt = (place: BookableRecord, when: When & { readonly table?: string }): string => {
  const time = exampleTime(place, when);
  if (time === null) return pageOf(place);
  return `${pageOf(place)}?${new URLSearchParams({ at: new Date(time).toISOString(), ...(when.table && { table: when.table }) })}`;
};

/**
 * What is not seen by opening one of the calendars, each a link to where it shows. A new feature that
 * needs one is a line here. A calendar can be deleted by itself, and then its lines go with it.
 */
const sightsOf = (records: readonly BookableRecord[]): Sight[] => {
  const place = records.find((r) => r.floor);
  const priced = records.find((r) => r.priceCents);
  return [
    ...(place
      ? [
          { label: "Two tables for one large party", href: bookingsAt(place, LARGE_PARTY) },
          { label: "An evening closed for a party", href: bookingsAt(place, CLOSED_EVENING) },
          { label: "A booking of your own", href: "/dashboard/bookings" },
          { label: "Opening hours", href: `${pageOf(place)}?tab=availability` },
          { label: "How people would find it in search", href: `${pageOf(place)}?tab=settings#search` },
        ]
      : []),
    ...(priced
      ? [
          { label: "A question for guests, and until when they can cancel", href: `${pageOf(priced)}?tab=settings` },
          { label: "Card payments for a class", href: `${pageOf(priced)}?tab=settings#payments` },
        ]
      : []),
    { label: "Bringing an old booking calendar over", href: "/dashboard/import?example" },
    { label: "What you get when you take your calendars with you", href: "/docs/guides/take-your-calendar" },
  ];
};

/** The made-up business on the dashboard, apart from the person's own calendars. */
export function ExampleGroup({ calendars }: { calendars: readonly { readonly record: BookableRecord; readonly row: CalendarRow }[] }) {
  const [first] = calendars;
  if (!first) return null;
  const records = calendars.map(({ record }) => record);
  const until = new Intl.DateTimeFormat("en-GB", { timeZone: first.record.timezone, day: "numeric", month: "long" }).format(exampleEnds(first.record));
  const asked = records.find((r) => r.bookingMode === "request");
  return (
    <section aria-labelledby="example" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h2 id="example" className="text-[1.0625rem] font-semibold tracking-[-0.01em] text-dt-ink">
          Example restaurant
        </h2>
        <p className="text-[13px] text-dt-ink-3">Only you see it. Removed on {until}.</p>
      </div>
      <CalendarList calendars={calendars.map(({ row }) => row)} />
      <ul className="overflow-hidden rounded-3xl border border-dt-line bg-dt-surface">
        {sightsOf(records).map(({ label, href }, i) => (
          <li key={label} className={i > 0 ? "border-t border-dt-line" : undefined}>
            <Link
              href={href}
              className="flex min-h-12 items-center justify-between gap-4 px-5 py-2 text-[15px] font-medium text-dt-ink outline-none transition-colors hover:bg-dt-sunken focus-visible:bg-dt-sunken focus-visible:ring-[3px] focus-visible:ring-dt-ink/20 focus-visible:ring-inset sm:px-6"
            >
              {label}
              <ChevronRight className="size-4 shrink-0 text-dt-ink-3" />
            </Link>
          </li>
        ))}
      </ul>
      {asked ? <AgentMessage folded title="Have your agent answer the requests" mcpUrl={MCP_URL} task={answerTask(asked.name)} /> : null}
      <RemoveExample />
    </section>
  );
}
