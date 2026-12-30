"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CalendarCheck, CreditCard, Loader2, Undo2 } from "lucide-react";
import { Button } from "@open-deltat/examples/components/ui/button";
import { viewPayment } from "@open-deltat/examples/actions/payments";
import { releasePublicHold } from "@open-deltat/examples/actions/public-booking";
import { cancelInWords } from "@open-deltat/examples/lib/booking-rules";
import { formatMoney } from "@open-deltat/examples/lib/money";
import type { PurchaseStatus, PurchaseView } from "@open-deltat/examples/lib/purchase-service";
import { Card, CardContent } from "@/components/ui/card";
import { useLocale } from "@/lib/use-locale";
import { AddToCalendar } from "./booked-next";import { spanLabel } from "./request-status";

// How one payment stands. It asks again while anything can still change, so coming back from Stripe
// ends at "Booked and paid" without a click.

/** How soon to ask again, or null once nothing more can happen by itself. */
const ASK_AGAIN_MS: Record<PurchaseStatus["kind"], number | null> = {
  working: 1_500,
  unpaid: 4_000,
  paid: null,
  not_charged: null,
  refunded: null,
};

const NOT_CHARGED: Record<Extract<PurchaseStatus, { kind: "not_charged" }>["why"], { title: string; text: string }> = {
  unpaid: { title: "The time ran out", text: "It was held for you for 10 minutes. You paid nothing." },
  taken: {
    title: "The time was gone",
    text: "You were not charged. Your bank may show the amount as reserved for a few days, then it disappears.",
  },
  refused: { title: "Your bank said no", text: "You were not charged and the time is free again. Another card may work." },
};

export function PaymentProgress({
  purchaseId,
  calendarId,
  calendar,
  initial,
}: {
  purchaseId: string;
  calendarId: string;
  calendar: { timezone: string } | null;
  initial: PurchaseView;
}) {
  const router = useRouter();
  const [view, setView] = useState(initial);
  const [pending, start] = useTransition();
  const { status } = view;

  useEffect(() => {
    const wait = ASK_AGAIN_MS[status.kind];
    if (wait === null) return;
    let gone = false;
    const timer = setTimeout(async () => {
      const next = await viewPayment(purchaseId).catch(() => null);
      // A fresh object even when nothing changed or nobody answered, so the next question is planned.
      if (!gone) setView((now) => (next?.ok ? next.value : { ...now, status: { ...now.status } }));
    }, wait);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [purchaseId, status]);

  const money = formatMoney(view.amountCents, view.currency);
  const calendarHref = `/b/${calendarId}`;

  const giveBack = () =>
    start(async () => {
      await releasePublicHold(calendarId, purchaseId);
      router.push(calendarHref);
    });

  return (
    <Card>
      <CardContent className="flex flex-col gap-6" aria-live="polite">
        {status.kind === "unpaid" ? (
          <>
            <Heading icon={<CreditCard />} title="Not paid yet">
              <TimeLeft until={status.until} />
            </Heading>
            <Facts view={view} calendar={calendar} money={money} />
            <div className="flex flex-col gap-2">
              <Button asChild className="h-11">
                <a href={status.url}>Pay {money}</a>
              </Button>
              <Button variant="ghost" className="h-11" onClick={giveBack} disabled={pending}>
                {pending ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : null}
                Give the time back
              </Button>
            </div>
          </>
        ) : status.kind === "working" ? (
          <>
            <Heading icon={<Loader2 className="animate-spin motion-reduce:animate-none" />} title="Booking your time">
              Your card is charged once the time is yours.
            </Heading>
            <Facts view={view} calendar={calendar} money={money} />
          </>
        ) : status.kind === "paid" ? (
          <>
            <Heading icon={<CalendarCheck />} title="Booked and paid">
              {cancelInWords(view.cancel, true)}
            </Heading>
            <Facts view={view} calendar={calendar} money={money} />
            <div className="flex flex-col gap-2">
              <AddToCalendar booking={view} />
              <Button asChild variant="outline" className="h-11 sm:h-9">
                <Link href="/dashboard/bookings">Your bookings</Link>
              </Button>
            </div>
          </>
        ) : status.kind === "refunded" ? (
          <>
            <Heading icon={<Undo2 />} title="Cancelled">
              {money} is going back to your card. Banks usually take 5 to 10 days to show it.
            </Heading>
            <PickAnother calendar={calendar} href={calendarHref} />
          </>
        ) : (
          <>
            <Heading icon={<CreditCard />} title={NOT_CHARGED[status.why].title}>
              {NOT_CHARGED[status.why].text}
            </Heading>
            <PickAnother calendar={calendar} href={calendarHref} />
          </>
        )}
      </CardContent>
    </Card>
  );
}

function Heading({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-dt-ink-2 [&_svg]:size-6" aria-hidden>
        {icon}
      </span>
      <h1 className="text-balance text-2xl font-semibold tracking-[-0.02em] text-dt-ink">{title}</h1>
      <p className="text-pretty text-[15px] leading-relaxed text-dt-ink-2">{children}</p>
    </div>
  );
}

function Facts({ view, calendar, money }: { view: PurchaseView; calendar: { timezone: string } | null; money: string }) {
  const locale = useLocale();
  return (
    <dl className="flex flex-col gap-2 border-y border-dt-line py-4 text-[15px]">
      <Fact label="What">{view.title}</Fact>
      {calendar ? <Fact label="When">{spanLabel(view.start, view.end, calendar.timezone, locale)}</Fact> : null}
      <Fact label="Price">{money}</Fact>
    </dl>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-6">
      <dt className="text-dt-ink-2">{label}</dt>
      <dd className="text-balance text-right font-medium tabular-nums text-dt-ink [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

function PickAnother({ calendar, href }: { calendar: object | null; href: string }) {
  if (!calendar) return null;
  return (
    <Button asChild className="h-11">
      <Link href={href}>Pick another time</Link>
    </Button>
  );
}

function TimeLeft({ until }: { until: number }) {
  // Null on the server and the first render: the two clocks never agree to the second.
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  if (now === null) return <>The time is held for you.</>;
  const seconds = Math.max(0, Math.ceil((until - now) / 1_000));
  return (
    <>
      The time is yours for another{" "}
      <span className="font-medium tabular-nums text-dt-ink">
        {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
      </span>
    </>
  );
}
