"use client";

import { toast } from "sonner";
import { cancelCalendarBooking } from "@open-deltat/examples/actions/my-bookables";
import { AskFirst } from "./ask-first";

/** Cancels a booking on the owner's calendar. */
export function CancelBooking({
  calendarId,
  bookingId,
  alongWith = "",
  stays = "",
  tells,
  onCancelled,
}: {
  calendarId: string;
  bookingId: string;
  /** The names of what was booked in one go with it, and goes with it. */
  alongWith?: string;
  /** What stood in the old calendar at the same time, with its times, and is still booked afterwards. */
  stays?: string;
  /** The address a message goes to, or null when nobody is told. */
  tells: string | null;
  onCancelled: () => Promise<void> | void;
}) {
  return (
    <AskFirst
      label="Cancel booking"
      question={`Cancel it for good${alongWith && `, with ${alongWith}`}? ${tells ? `${tells} gets a message.` : "No message goes out, so tell them yourself."}${stays && ` Still booked after that: ${stays}.`}`}
      yes="Yes, cancel it"
      run={async () => {
        const result = await cancelCalendarBooking(calendarId, bookingId);
        // After a refusal too: the list on screen may be the thing that is out of date.
        await onCancelled();
        // It stays until it is closed: the booking has left the list, and the address with it.
        if (result.ok && tells && !result.value.guestIsMailed) {
          toast.warning(`Cancelled, but no message went to ${tells}. Tell them yourself.`, { duration: Infinity, closeButton: true });
        }
        return result;
      }}
    />
  );
}
