import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { viewPayment } from "@open-deltat/examples/actions/payments";
import { getPublicBookable } from "@open-deltat/examples/actions/public-bookables";
import { whoAmI } from "@open-deltat/examples/actions/my-bookables";
import { authEnabled, hasSessionCookie } from "@open-deltat/examples/lib/auth-session";
import { AmbientBackground } from "@/components/ambient-background";
import { PaymentProgress } from "@/components/booking/payment-progress";
import { SessionEnded } from "@/components/dashboard/session-ended";

// Where Stripe sends someone back to, paid or not, and where they can always look again.

export const metadata: Metadata = { title: "Your payment", robots: { index: false, follow: false } };

export default async function PaymentPage({ params }: { params: Promise<{ id: string; purchase: string }> }) {
  const { id, purchase } = await params;
  if (!(await whoAmI())) {
    if (!authEnabled()) notFound();
    const here = `/b/${encodeURIComponent(id)}/payment/${encodeURIComponent(purchase)}`;
    if (!(await hasSessionCookie())) redirect(`/auth/login?returnTo=${encodeURIComponent(here)}`);
    return <SessionEnded title="Your payment" returnTo={here} />;
  }
  const [payment, record] = await Promise.all([viewPayment(purchase), getPublicBookable(id)]);
  if (!payment.ok) notFound();
  return (
    <main className="mx-auto flex w-full max-w-md flex-col px-4 py-12 sm:px-6 sm:py-20">
      <AmbientBackground />
      <PaymentProgress
        purchaseId={purchase}
        calendarId={id}
        // An owner may have deleted the calendar since. The payment is still theirs to look at.
        calendar={record ? { name: record.name, timezone: record.timezone } : null}
        initial={payment.value}
      />
    </main>
  );
}
