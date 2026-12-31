"use client";

import { CalendarCheck, Clock, CreditCard, Loader2 } from "lucide-react";
import { Button } from "@open-deltat/examples/components/ui/button";
import type { Price } from "@open-deltat/examples/lib/agreed-price";
import { cancelInWords } from "@open-deltat/examples/lib/booking-rules";
import { Badge } from "@/components/ui/badge";
import { EmailField, NameField, QuestionFields } from "./guest-fields";
import { formatPrice } from "./price";
import type { Held, Hold } from "./use-hold";

/** What is held and for how long, who it is for, and the button that books it. */
export function HoldForm({
  hold,
  held,
  title,
  name = null,
  when,
  signedIn,
  paidByCard,
  autoPayCard,
  mailOn,
  autoFocus,
}: {
  hold: Hold;
  held: Held;
  title: string;
  /** The person or room that is held, where a calendar has several. */
  name?: string | null;
  when: string;
  signedIn: boolean;
  /** The owner takes card payments here, so a held time is paid for, not just confirmed. */
  paidByCard: boolean;
  /** The saved card auto-pay charges, or null when the person pays on Stripe's page. */
  autoPayCard: string | null;
  /** This site sends confirmations. */
  mailOn: boolean;
  autoFocus: boolean;
}) {
  const { secondsLeft, pending, form } = hold;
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
  const mailComes = mailOn && (mail.kind === "any" || mail.email?.toLowerCase() === form.typed.email.trim().toLowerCase());
  /** What they agree to. A booking that can be cancelled at any time is as usual, so it needs no words. */
  const terms = paidByCard
    ? [autoPayCard === null ? "You pay on Stripe's page." : `Auto-pay charges ${autoPayCard}.`, cancelInWords(held.cancel, true)]
    : [
        ...(costs ? ["Nothing is charged now. You pay them directly."] : []),
        // Without an account there is nothing to show that the booking is theirs.
        ...(held.cancel.kind === "always" ? [] : [signedIn ? cancelInWords(held.cancel) : "Only the owner can cancel this for you, because you are not signed in."]),
      ];
  const mmss = `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")}`;
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        if (paidByCard) hold.pay(autoPayCard !== null);
        else hold.confirm();
      }}
      className="contents"
    >
      <div className="flex flex-col items-center gap-1 text-center">
        <p className="text-muted-foreground text-sm">{title}</p>
        {name ? <p className="text-lg font-semibold [overflow-wrap:anywhere]">{name}</p> : null}
        <p className={name ? "font-medium text-balance" : "text-lg font-semibold text-balance"}>{when}</p>
        {costs ? <p className="font-medium tabular-nums">{priceLabel}</p> : null}
        <Badge variant={secondsLeft <= 60 ? "destructive" : "secondary"} className="mt-1 gap-1 tabular-nums">
          <Clock className="size-3" />
          {mmss} left
        </Badge>
      </div>
      <NameField form={form} autoFocus={autoFocus} />
      <EmailField form={form} label={mailComes ? "Email for the confirmation" : "Email"} placeholder={mailComes ? "The owner sees it too" : "Only the owner sees it"}>
        {mailOn && mail.kind === "only" && !mailComes
          ? mail.email === null
            ? "No confirmation email will come: too many went out today. Once it is booked, you can add it to your calendar."
            : `No confirmation email will come today, unless you use ${mail.email}, the address you sign in with.`
          : null}
      </EmailField>
      <QuestionFields form={form} />
      {held.before ? (
        <p role="alert" className="rounded-lg bg-dt-held-soft px-3 py-2 text-sm text-pretty text-dt-held-ink">
          The owner has just changed the price from {labelOf(held.before)} to {priceLabel}. Nothing is booked yet.
        </p>
      ) : null}
      <div className="flex gap-2">
        {paidByCard ? (
          <Button type="submit" disabled={pending} className="h-11 flex-1 sm:h-9">
            {pending ? <Loader2 className="animate-spin" /> : <CreditCard />}
            {autoPayCard === null ? "Pay" : "Book and pay"} {priceLabel}
          </Button>
        ) : (
          <Button type="submit" disabled={pending} className="h-11 flex-1 sm:h-9">
            {pending ? <Loader2 className="animate-spin" /> : <CalendarCheck />}
            {held.before ? `Book for ${priceLabel}` : "Confirm booking"}
          </Button>
        )}
        <Button type="button" variant="ghost" onClick={hold.letGo} disabled={pending} className="h-11 sm:h-9">
          Back
        </Button>
      </div>
      {terms.length > 0 ? <p className="text-center text-sm text-pretty text-dt-ink-2">{terms.join(" ")}</p> : null}
    </form>
  );
}
