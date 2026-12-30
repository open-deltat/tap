"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { cancelCalendarBooking } from "@open-deltat/examples/actions/my-bookables";
import { Button } from "@open-deltat/examples/components/ui/button";

/** Cancels a booking on the owner's calendar. Asks once more in its own place, since the guest loses the time for good. */
export function CancelBooking({ calendarId, bookingId, onCancelled }: { calendarId: string; bookingId: string; onCancelled: () => Promise<void> | void }) {
  const [asking, setAsking] = useState(false);
  const [pending, start] = useTransition();
  const cancel = () =>
    start(async () => {
      const result = await cancelCalendarBooking(calendarId, bookingId).catch(() => ({ ok: false, error: "No answer, so it may not be cancelled. Try again." }) as const);
      if (!result.ok) toast.error(result.error);
      await onCancelled();
      setAsking(false);
    });
  if (!asking) {
    return (
      <Button variant="outline" size="sm" className="self-start max-sm:h-11" onClick={() => setAsking(true)}>
        Cancel booking
      </Button>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <p className="text-pretty text-sm text-dt-ink">Cancel it for good? No message goes out, so tell them yourself.</p>
      <div className="flex gap-2">
        <Button variant="destructive" size="sm" className="max-sm:h-11" disabled={pending} onClick={cancel}>
          Yes, cancel it
        </Button>
        {/* Focus lands on the harmless answer, so a second Enter does not cancel anything. */}
        <Button variant="ghost" size="sm" className="max-sm:h-11" disabled={pending} onClick={() => setAsking(false)} autoFocus>
          Keep it
        </Button>
      </div>
    </div>
  );
}
