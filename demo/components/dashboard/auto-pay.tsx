"use client";

import { useState, useTransition } from "react";
import { Switch } from "radix-ui";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@open-deltat/examples/components/ui/button";
import { removeSavedCard, setUpAutoPay, turnAutoPay } from "@open-deltat/examples/actions/payments";
import type { AutoPayState } from "@open-deltat/examples/lib/auto-pay";

// A person's saved card and whether booking charges it straight away. Below their bookings, because
// it is about paying for the next one.

const NO_ANSWER = { ok: false, error: "We could not reach the server. Try again." } as const;

export function AutoPay({
  initial,
  aDay,
}: {
  initial: Exclude<AutoPayState, { kind: "unavailable" }>;
  /** The most auto-pay charges in 24 hours, in whole units of any currency. */
  aDay: number;
}) {
  const [state, setState] = useState(initial);
  const [pending, start] = useTransition();

  const saveCard = () =>
    start(async () => {
      const result = await setUpAutoPay().catch(() => NO_ANSWER);
      if (result.ok) window.location.assign(result.value.url);
      else toast.error(result.error);
    });

  /** Shown at once, and put back if the server could not do it. */
  const change = (next: typeof state, save: () => Promise<{ ok: true } | { ok: false; error: string }>) => {
    const before = state;
    setState(next);
    start(async () => {
      const result = await save().catch(() => NO_ANSWER);
      if (result.ok) return;
      setState(before);
      toast.error(result.error);
    });
  };

  return (
    <section className="flex flex-col gap-3 border-t border-dt-line pt-6">
      <div className="flex items-center justify-between gap-6">
        <h2 id="auto-pay" className="text-[15px] font-semibold text-dt-ink">
          Auto-pay
        </h2>
        {state.kind === "saved" ? (
          <Switch.Root
            aria-labelledby="auto-pay"
            checked={state.on}
            disabled={pending}
            onCheckedChange={(on) => change({ ...state, on }, () => turnAutoPay(on))}
            className="relative h-6 w-10 shrink-0 rounded-full bg-dt-ink-3 outline-none transition-colors duration-150 after:absolute after:-inset-2.5 focus-visible:ring-[3px] focus-visible:ring-dt-ink/20 data-[state=checked]:bg-dt-ink motion-reduce:transition-none"
          >
            <Switch.Thumb className="block size-5 translate-x-0.5 rounded-full bg-dt-surface transition-transform duration-150 data-[state=checked]:translate-x-[18px] motion-reduce:transition-none" />
          </Switch.Root>
        ) : null}
      </div>
      {state.kind === "none" ? (
        <>
          <p className="max-w-prose text-pretty text-[15px] text-dt-ink-2">
            Save a card, and booking a paid time charges it straight away. Stripe keeps the card, we never see the number.
          </p>
          <Button variant="outline" className="h-11 w-fit sm:h-9" onClick={saveCard} disabled={pending}>
            {pending ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : null}
            Save a card at Stripe
          </Button>
        </>
      ) : (
        <>
          <p className="max-w-prose text-pretty text-[15px] text-dt-ink-2">
            {state.on
              ? `Booking a paid time charges ${state.card} straight away, up to ${aDay} a day in total. Above that, or if your bank asks, you confirm at Stripe.`
              : `Off. You pay each booking on Stripe's page. ${state.card} stays saved.`}
          </p>
          <div className="flex gap-2">
            <Button variant="outline" className="h-11 sm:h-9" onClick={saveCard} disabled={pending}>
              Use another card
            </Button>
            <Button variant="ghost" className="h-11 sm:h-9" onClick={() => change({ kind: "none" }, removeSavedCard)} disabled={pending}>
              Remove card
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
