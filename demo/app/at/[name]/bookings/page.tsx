import { notFound, redirect } from "next/navigation";
import { authEnabled, getSessionPrincipal, hasSessionCookie } from "@open-deltat/examples/lib/auth-session";
import { accountNames, farBookings } from "@open-deltat/examples/lib/names-live";
import { nameProblem } from "@open-deltat/examples/lib/name-rules";
import { AmbientBackground } from "@/components/ambient-background";
import { bookingRow } from "@/components/dashboard/booking-row";
import { MyBookingsList } from "@/components/dashboard/my-bookings-list";
import { SessionEnded } from "@/components/dashboard/session-ended";

/** What the signed-in person booked with whoever has this name, and cancelling one. */
export default async function NameBookingsPage({ params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  if (nameProblem(name) !== null || !authEnabled()) notFound();
  if (accountNames.accountOf(name)) redirect("/dashboard/bookings");
  const here = `/at/${name}/bookings`;
  const person = await getSessionPrincipal();
  if (!person) {
    if (!(await hasSessionCookie())) redirect(`/auth/login?returnTo=${here}`);
    return <SessionEnded title="Your bookings" returnTo={here} />;
  }
  const bookings = await farBookings.mine(name, person.principalId);
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 py-12 sm:px-6">
      <AmbientBackground />
      <h1 className="text-[1.75rem] font-semibold tracking-[-0.02em] text-balance text-dt-ink">Your bookings</h1>
      {!bookings.ok ? (
        <p className="text-dt-ink-2">{bookings.error}</p>
      ) : bookings.value.length === 0 ? (
        <p className="text-dt-ink-2">Nothing coming up here.</p>
      ) : (
        <MyBookingsList bookings={bookings.value.map(bookingRow)} />
      )}
    </main>
  );
}
