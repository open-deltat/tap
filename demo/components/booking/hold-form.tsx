"use client";

import { CalendarCheck, Clock, CreditCard, Loader2 } from "lucide-react";
import { Button } from "@open-deltat/examples/components/ui/button";
import { Input } from "@open-deltat/examples/components/ui/input";
import { Label } from "@open-deltat/examples/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { formatPrice } from "./price";
import type { Price } from "@open-deltat/examples/lib/agreed-price";
import type { Held, Hold } from "./use-hold";

/** What is held and for how long, who it is for, and the button that books it. */
export function HoldForm({
  hold,
  held,
  title,
  when,
  paidByCard,
  autoPayCard,
  mailOn,
  autoFocus,
}: {
  hold: Hold;
  held: Held;
  title: string;
  when: string;
  /** The owner takes card payments here, so a held time is paid for, not just confirmed. */
  paidByCard: boolean;
  /** The saved card auto-pay charges, or null when the person pays on Stripe's page. */
  autoPayCard: string | null;
  /** This site sends confirmations. */
  mailOn: boolean;
  autoFocus: boolean;
}) {
  const { secondsLeft, pending } = hold;
  if (hold.unclear) {
    return (
      <div role="alert" className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <p className="text-lg font-semibold tracking-tight text-balance text-dt-ink">We do not know yet whether you are booked</p>
          <p className="text-sm text-dt-ink-2">{when}</p>
        </div>
        <p className="text-sm text-pretty text-dt-ink-2">
          The answer got lost on the way. Check again in a minute: you never get booked twice. If it stays like this, ask them directly before you book another time.
        </p>
        <div className="flex gap-2">
          <Button onClick={hold.confirm} disabled={pending} className="h-11 flex-1 sm:h-9">
            {pending ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : null}
            Check again
          </Button>
          <Button variant="ghost" onClick={hold.letGo} disabled={pending} className="h-11 sm:h-9">
            Back to the times
          </Button>
        </div>
      </div>
    );
  }
  const labelOf = ({ amountCents, currency }: Price) => formatPrice(amountCents, currency);
  const priceLabel = labelOf(held.price);
  const costs = held.price.amountCents > 0;
  const { mail } = held;
  const mailComes = mailOn && (mail.kind === "any" || mail.email?.toLowerCase() === hold.email.trim().toLowerCase());
  const mmss = `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")}`;
  return (
    <>
      <div className="flex flex-col items-center gap-1 text-center">
        <p className="text-muted-foreground text-sm">{title}</p>
        <p className="text-lg font-semibold">{when}</p>
        {costs ? <p className="font-medium tabular-nums">{priceLabel}</p> : null}
        <Badge variant={secondsLeft <= 60 ? "destructive" : "secondary"} className="mt-1 gap-1 tabular-nums">
          <Clock className="size-3" />
          {mmss} left
        </Badge>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="booker-name">Your name</Label>
        <Input
          id="booker-name"
          value={hold.name}
          onChange={(e) => hold.setName(e.target.value)}
          placeholder="So they know who is coming"
          maxLength={60}
          autoComplete="name"
          autoFocus={autoFocus}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="booker-email">{mailComes ? "Email for the confirmation (optional)" : "Email (optional)"}</Label>
        <Input
          id="booker-email"
          type="email"
          value={hold.email}
          onChange={(e) => hold.setEmail(e.target.value)}
          placeholder={mailComes ? "The owner sees it too" : "Only the owner sees it"}
          maxLength={254}
          autoComplete="email"
          aria-describedby="booker-email-note"
        />
        {mailOn && mail.kind === "only" && !mailComes ? (
          <p id="booker-email-note" className="text-sm text-pretty text-dt-ink-2 [overflow-wrap:anywhere]">
            {mail.email === null
              ? "No confirmation email will come: too many went out today. Once it is booked, you can add it to your calendar."
              : `No confirmation email will come today, unless you use ${mail.email}, the address you sign in with.`}
          </p>
        ) : null}
      </div>
      {held.before ? (
        <p role="alert" className="rounded-lg bg-dt-held-soft px-3 py-2 text-sm text-pretty text-dt-held-ink">
          The owner has just changed the price from {labelOf(held.before)} to {priceLabel}. Nothing is booked yet.
        </p>
      ) : null}
      <div className="flex gap-2">
        {paidByCard ? (
          <Button onClick={() => hold.pay(autoPayCard !== null)} disabled={pending} className="h-11 flex-1 sm:h-9">
            {pending ? <Loader2 className="animate-spin" /> : <CreditCard />}
            {autoPayCard === null ? "Pay" : "Book and pay"} {priceLabel}
          </Button>
        ) : (
          <Button onClick={hold.confirm} disabled={pending} className="h-11 flex-1 sm:h-9">
            {pending ? <Loader2 className="animate-spin" /> : <CalendarCheck />}
            {held.before ? `Book for ${priceLabel}` : "Confirm booking"}
          </Button>
        )}
        <Button variant="ghost" onClick={hold.letGo} disabled={pending} className="h-11 sm:h-9">
          Back
        </Button>
      </div>
      {paidByCard ? (
        <p className="text-muted-foreground text-center text-xs">
          {autoPayCard === null ? "You pay on Stripe's page." : `Auto-pay charges ${autoPayCard}.`} Cancel before it starts and you get everything back.
        </p>
      ) : costs ? (
        <p className="text-muted-foreground text-center text-xs">Nothing is charged now. You pay them directly.</p>
      ) : null}
    </>
  );
}
