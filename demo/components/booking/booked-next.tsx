import { CalendarPlus } from "lucide-react";
import { Button } from "@open-deltat/examples/components/ui/button";
import type { Booked } from "@open-deltat/examples/lib/bookable-service";
import { renderBooking } from "@open-deltat/examples/lib/ics";
import { bookingsHref } from "./booker-refusal";
import type { Held } from "./use-hold";

export interface Confirmed extends Held, Booked {
  readonly email: string;
}

/** A calendar file made from what the page already knows, so it works where no messages go out. */
export function AddToCalendar({ booking }: { booking: { calendarUid: string; title: string; start: number; end: number } }) {
  const { calendarUid: uid, title: summary, start, end } = booking;
  const file = renderBooking({ uid, start, end, summary }, { cancelled: false, organizer: null });
  return (
    <Button asChild className="h-11 sm:h-9">
      <a href={`data:text/calendar;charset=utf-8,${encodeURIComponent(file)}`} download="booking.ics">
        <CalendarPlus /> Add to your calendar
      </a>
    </Button>
  );
}

/** What somebody can do once the time is theirs. */
export function BookedNext({ booked, signedIn, onAnother }: { booked: Confirmed; signedIn: boolean; onAnother: () => void }) {
  return (
    <>
      <p className="text-sm text-pretty text-dt-ink-2 [overflow-wrap:anywhere]">
        {booked.mailed ? `A confirmation is on its way to ${booked.email}.` : "No confirmation is sent, so note it down."}
      </p>
      <div className="flex flex-col gap-2">
        <AddToCalendar booking={booked} />
        {signedIn ? (
          <Button asChild variant="outline" className="h-11 sm:h-9">
            {/* Not a Link: from the page of a short name this can lead to a page with the site's own bar, or to another host. */}
            <a href={bookingsHref(booked.ids[0])}>Your bookings</a>
          </Button>
        ) : null}
        <Button variant="ghost" className="h-11 sm:h-9" onClick={onAnother}>
          Book another
        </Button>
      </div>
    </>
  );
}
