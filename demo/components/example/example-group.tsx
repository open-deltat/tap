import { AWAY, CLOSED_EVENING, LARGE_PARTY, PRACTICE_NAMES, type When } from "@open-deltat/examples/lib/example-business";
import { exampleAway, exampleEnds, exampleTime } from "@open-deltat/examples/lib/example-service";
import { isDrawn, isListed } from "@open-deltat/examples/lib/place-times";
import type { BookableRecord } from "@open-deltat/examples/lib/public-bookables";
import { MCP_URL } from "@/components/connect-agent";
import { answerTask } from "@/components/create/agent-message";
import { AgentMessage } from "@/components/create/agent-message-block";
import { CalendarList, type CalendarRow } from "@/components/dashboard/calendar-list";
import { Folded, RowLink } from "./folded";
import { OtherBusinesses } from "./other-businesses";
import { RemoveExample } from "./remove-example";

interface Sight {
  readonly label: string;
  readonly href: string;
}
interface Shown {
  readonly record: BookableRecord;
  readonly row: CalendarRow;
}

const pageOf = ({ id }: BookableRecord) => `/dashboard/c/${id}`;
const bookingsAt = (place: BookableRecord, time: number | null, table?: string): string =>
  time === null ? pageOf(place) : `${pageOf(place)}?${new URLSearchParams({ at: new Date(time).toISOString(), ...(table && { table }) })}`;

/**
 * What is not seen by opening one of the calendars, each a link to where it shows. A new feature that
 * needs one is a line here. A calendar can be deleted by itself, and then its lines go with it.
 */
const restaurantSights = (records: readonly BookableRecord[]): Sight[] => {
  const place = records.find(isDrawn);
  const priced = records.find((r) => r.priceCents);
  const at = (place: BookableRecord, when: When & { readonly table?: string }) => bookingsAt(place, exampleTime(place, when), when.table);
  return [
    ...(place
      ? [
          { label: "Two tables for one large party", href: at(place, LARGE_PARTY) },
          { label: "An evening closed for a party", href: at(place, CLOSED_EVENING) },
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

const practiceSights = (records: readonly BookableRecord[]): Sight[] => {
  const team = records.find(isListed);
  if (!team) return [];
  return [
    { label: `${AWAY.name} away for a day`, href: bookingsAt(team, exampleAway(team, AWAY), AWAY.name) },
    { label: "Each doctor's own hours", href: `${pageOf(team)}?tab=people` },
  ];
};

function Business({ name, calendars, sights }: { name: string; calendars: readonly Shown[]; sights: readonly Sight[] }) {
  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-[15px] text-dt-ink-2">{name}</h3>
      <CalendarList calendars={calendars.map(({ row }) => row)} />
      {sights.length > 0 ? (
        <Folded title="Things to try">
          {sights.map((sight) => (
            <RowLink key={sight.label} {...sight} />
          ))}
        </Folded>
      ) : null}
    </div>
  );
}

/** The made-up businesses on the dashboard, apart from the person's own calendars. */
export function ExampleGroup({ calendars }: { calendars: readonly Shown[] }) {
  const [first] = calendars;
  if (!first) return null;
  const until = new Intl.DateTimeFormat("en-GB", { timeZone: first.record.timezone, day: "numeric", month: "long" }).format(exampleEnds(first.record));
  const [practice, restaurant] = [true, false].map((of) => calendars.filter(({ record }) => PRACTICE_NAMES.includes(record.name) === of));
  const recordsOf = (some: readonly Shown[] = []) => some.map(({ record }) => record);
  const asked = recordsOf(restaurant).find((r) => r.bookingMode === "request");
  return (
    <section aria-labelledby="example" className="flex flex-col gap-6">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h2 id="example" className="text-[1.0625rem] font-semibold tracking-[-0.01em] text-dt-ink">
          Two example businesses
        </h2>
        <p className="text-[13px] text-dt-ink-3">Only you see them. They disappear on {until}.</p>
      </div>
      {restaurant?.length ? (
        <div className="flex flex-col gap-3">
          <Business name="A restaurant" calendars={restaurant} sights={restaurantSights(recordsOf(restaurant))} />
          {asked ? <AgentMessage folded title="Have your agent answer the requests" mcpUrl={MCP_URL} task={answerTask(asked.name)} /> : null}
        </div>
      ) : null}
      {practice?.length ? <Business name="A practice with three doctors" calendars={practice} sights={practiceSights(recordsOf(practice))} /> : null}
      <OtherBusinesses />
      <RemoveExample />
    </section>
  );
}
