"use client";

import { useTransition } from "react";
import { toast } from "sonner";
import { CircleCheck, Loader2 } from "lucide-react";
import { Button } from "@open-deltat/examples/components/ui/button";
import { setUpCardPayments } from "@open-deltat/examples/actions/payments";
import type { BookingMode } from "@open-deltat/examples/lib/booking-rules";
import type { SellerState } from "@open-deltat/examples/lib/purchase-service";

// The owner's side of card payments: one Stripe account, theirs, for all their calendars.
export function CardPayments({
  calendarId,
  state,
  price,
  mode,
}: {
  calendarId: string;
  state: Exclude<SellerState, "unavailable">;
  /** What one booking costs, or null while the calendar is free. */
  price: string | null;
  /** What the owner approves first is not paid online. */
  mode: BookingMode;
}) {
  const [pending, start] = useTransition();
  const goToStripe = () =>
    start(async () => {
      const result = await setUpCardPayments(calendarId).catch(
        () => ({ ok: false, error: "We could not reach the server. Try again." }) as const
      );
      if (result.ok) window.location.assign(result.value.url);
      else toast.error(result.error);
    });

  if (state !== "ready") {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-muted-foreground max-w-prose text-sm">
          {state === "paused"
            ? "Stripe has paused your card payments, so nobody can book a paid time here. Stripe shows what it needs from you."
            : "Visitors pay when they book, and the money goes straight to your own Stripe account."}
          {price === null ? " This calendar is free until you set a price under Availability." : null}
        </p>
        <Button variant="outline" className="h-11 sm:h-9" onClick={goToStripe} disabled={pending}>
          {pending ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : null}
          {state === "none" ? "Set up with Stripe" : "Finish at Stripe"}
        </Button>
      </div>
    );
  }
  return (
    <div className="flex max-w-prose flex-col gap-1 text-sm">
      <p className="flex items-center gap-2 font-medium">
        <CircleCheck className="size-4" aria-hidden />
        {price === null
          ? "Ready. Set a price under Availability to start."
          : mode === "request"
            ? "Not used here: visitors ask first, and requests are not paid online."
            : `Visitors pay ${price} when they book.${mode === "soon" ? " What you approve first is not paid online." : ""}`}
      </p>
      <p className="text-muted-foreground">Whoever cancels a booking, you or the visitor, the visitor gets the full amount back.</p>
    </div>
  );
}
