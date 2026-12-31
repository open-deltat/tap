import { redirect } from "next/navigation";
import { whoAmI } from "@open-deltat/examples/actions/my-bookables";
import { myBookings } from "@open-deltat/examples/actions/my-bookings";
import { myAutoPay } from "@open-deltat/examples/actions/payments";
import { authEnabled, hasSessionCookie } from "@open-deltat/examples/lib/auth-session";
import { AUTO_PAY_A_DAY_CENTS } from "@open-deltat/examples/lib/purchase-service";
import { AmbientBackground } from "@/components/ambient-background";
import { AutoPay } from "@/components/dashboard/auto-pay";
import { bookingRow } from "@/components/dashboard/booking-row";
import { DashboardHeader } from "@/components/dashboard/dashboard-header";
import { MyBookingsList } from "@/components/dashboard/my-bookings-list";
import { SessionEnded } from "@/components/dashboard/session-ended";

// The bookings the signed-in person made on anyone's calendar, and cancelling one.

export const metadata = { title: "Your bookings" };

const HERE = "/dashboard/bookings";

export default async function MyBookingsPage() {
  if (!(await whoAmI())) {
    if (!authEnabled()) redirect("/");
    if (!(await hasSessionCookie())) redirect(`/auth/login?returnTo=${HERE}`);
    return <SessionEnded title="Your bookings" returnTo={HERE} />;
  }

  const [bookings, autoPay] = await Promise.all([myBookings(), myAutoPay()]);
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 py-12 sm:px-6">
      <AmbientBackground />
      <DashboardHeader page="bookings" />
      {!bookings.ok ? (
        <p className="text-dt-ink-2">{bookings.error} Reload the page to try again.</p>
      ) : bookings.value.length === 0 ? (
        <p className="text-dt-ink-2">Nothing coming up. A time you book while signed in shows here.</p>
      ) : (
        <MyBookingsList bookings={bookings.value.map(bookingRow)} />
      )}
      {autoPay.kind === "unavailable" ? null : <AutoPay initial={autoPay} aDay={AUTO_PAY_A_DAY_CENTS / 100} />}
    </main>
  );
}
