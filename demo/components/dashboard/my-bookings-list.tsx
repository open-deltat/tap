"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@open-deltat/examples/components/ui/button";
import { cancelMyBooking } from "@open-deltat/examples/actions/my-bookings";
import type { Answer } from "@open-deltat/examples/lib/booking-questions";
import { Answers } from "@/components/answers";
import { pageHref } from "@/components/booking/booker-refusal";
import { ExampleMark } from "@/components/example/example-mark";

// The bookings a signed-in person made, soonest first, each with its way out. Cancelling asks once,
// because the time is free for anyone else the moment it goes through.

export interface MyBookingRow {
  id: string;
  calendarId: string;
  calendarName: string;
  /** In the calendar's own time zone, which it names. */
  when: string;
  started: boolean;
  /** By the rule it was booked under, which `cancelRule` says in words where it is not the usual one. */
  canCancel: boolean;
  cancelRule: string | null;
  answers: readonly Answer[];
  withPass: boolean;
  /** What was paid by card, e.g. "€20.00", or null. */
  paid: string | null;
  example: boolean;
}

export function MyBookingsList({ bookings }: { bookings: readonly MyBookingRow[] }) {
  return (
    <ul className="overflow-hidden rounded-3xl border border-dt-line bg-dt-surface shadow-dt-surface">
      {bookings.map((b, i) => (
        <li key={b.id} className={i > 0 ? "border-t border-dt-line" : undefined}>
          <BookingRow booking={b} />
        </li>
      ))}
    </ul>
  );
}

function BookingRow({ booking }: { booking: MyBookingRow }) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [pending, start] = useTransition();

  const cancel = () =>
    start(async () => {
      const result = await cancelMyBooking(booking.id).catch(
        () => ({ ok: false, error: "We could not reach the server. Try again." }) as const
      );
      if (result.ok) toast.success(`Cancelled: ${booking.when}${booking.paid ? `. ${booking.paid} is going back to your card.` : ""}`);
      else toast.error(result.error);
      // After a refusal too: the list on screen may be the thing that is out of date.
      start(() => {
        setAsking(false);
        router.refresh();
      });
    });

  return (
    <div className="flex flex-col gap-3 px-5 py-4 sm:px-6">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-[15px] font-medium tabular-nums text-dt-ink">{booking.when}</p>
          <Link
            href={pageHref(booking.calendarId)}
            className="block py-1 text-[13px] text-dt-ink-3 underline-offset-4 [overflow-wrap:anywhere] hover:underline"
          >
            {booking.calendarName}
            {booking.example ? <ExampleMark className="ml-2 align-middle" /> : null}
          </Link>
          {booking.paid ? <p className="text-[13px] tabular-nums text-dt-ink-2">{booking.paid} paid</p> : null}
          {booking.cancelRule && !booking.started ? <p className="text-[13px] text-pretty text-dt-ink-2">{booking.cancelRule}</p> : null}
          <Answers answers={booking.answers} />
        </div>
        {booking.started ? (
          <span className="shrink-0 text-[13px] text-dt-ink-3">Started</span>
        ) : asking || !booking.canCancel ? null : (
          <Button variant="outline" className="h-11 shrink-0 sm:h-9" aria-label={`Cancel ${booking.when}`} onClick={() => setAsking(true)}>
            Cancel
          </Button>
        )}
      </div>
      {asking ? (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-dt-ink-2">
            {booking.paid ? `You get ${booking.paid} back. ` : null}
            Someone else can book this time once you cancel.{booking.withPass ? " You do not get your booking pass back." : null}
          </p>
          <div className="flex shrink-0 gap-2">
            <Button variant="destructive" className="h-11 sm:h-9" onClick={cancel} disabled={pending}>
              {pending ? <Loader2 className="animate-spin" /> : null}
              Cancel booking
            </Button>
            {/* Focus lands on the harmless answer, so a second Enter does not cancel anything. */}
            <Button variant="ghost" className="h-11 sm:h-9" onClick={() => setAsking(false)} disabled={pending} autoFocus>
              Keep it
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
