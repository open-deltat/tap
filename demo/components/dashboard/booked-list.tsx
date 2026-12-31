import { itemsOf } from "@open-deltat/examples/lib/people-list";
import type { Place } from "@open-deltat/examples/lib/place-times";
import { Answers } from "@/components/answers";
import { useLocale } from "@/lib/use-locale";
import { CancelBooking } from "./cancel-booking";
import { sayTimes } from "./day-view";
import { atTheSameTime, type LiveBooking } from "./live-booking";

export const whoBooked = (b: LiveBooking): string => b.name ?? "Booked";
/** In place of a table's name, for a booking on the calendar itself: made before there was a plan to pick from. */
export const BEFORE_PLAN = "Before the plan";

/** Bookings on a place, with who booked and the way to cancel. A group is one line, under the first of its tables. */
export function BookedList({
  place,
  shown,
  all,
  named,
  mailOn,
  onCancelled,
}: {
  place: Place;
  shown: readonly LiveBooking[];
  /** Everything on the place, for what the same person has at the same time. */
  all: readonly LiveBooking[];
  /** Say which table or person each is for. */
  named: boolean;
  /** This site sends messages to guests. */
  mailOn: boolean;
  onCancelled: () => void;
}) {
  const { timezone, floor } = place;
  const locale = useLocale();
  const nameOf = new Map([[place.id, BEFORE_PLAN], ...itemsOf(floor).map((i) => [i.id, i.name] as const)]);
  const namesOf = (ids: readonly string[]) => ids.map((id) => nameOf.get(id) ?? "").join(", ");
  const others = (b: LiveBooking) => atTheSameTime(b, all).map((o) => `${whoBooked(o)}, ${sayTimes(o, timezone, locale)}`).join("; ");
  return (
    <ul className="@container flex flex-col gap-3 text-sm">
      {shown.filter((b, i) => !shown.slice(0, i).some((o) => o.start === b.start && o.alongWith.includes(b.resourceId))).map((b) => (
        <li key={b.id} className="flex flex-col gap-2 border-t border-dt-line pt-3 @md:flex-row @md:items-start @md:justify-between @md:gap-6">
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <p className="font-medium tabular-nums text-dt-ink">
              {named ? `${namesOf([b.resourceId, ...b.alongWith])}, ` : ""}
              {sayTimes(b, timezone, locale)}
            </p>
            <p className="text-dt-ink-2">{whoBooked(b)}</p>
            {!named && b.alongWith.length > 0 ? <p className="text-dt-ink-2">Together with {namesOf(b.alongWith)}</p> : null}
            {b.email ? <p className="text-dt-ink-3">{b.email}</p> : null}
            <Answers answers={b.answers} />
            {others(b) ? <p className="text-dt-ink-2">At the same time: {others(b)}</p> : null}
          </div>
          <CancelBooking calendarId={place.id} bookingId={b.id} alongWith={namesOf(b.alongWith)} stays={others(b)} tells={mailOn && !b.guestUntold ? b.email : null} onCancelled={onCancelled} />
        </li>
      ))}
    </ul>
  );
}
