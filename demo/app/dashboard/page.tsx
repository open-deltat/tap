import { redirect } from "next/navigation";
import { myBookables, myOwnerMail, whoAmI } from "@open-deltat/examples/actions/my-bookables";
import { calendarMeetingRequests } from "@open-deltat/examples/actions/meeting-requests";
import { maySetUpCalendars } from "@open-deltat/examples/lib/accounts-live";
import { authEnabled, getSessionPrincipal, hasSessionCookie } from "@open-deltat/examples/lib/auth-session";
import { TYPED_A_DAY } from "@open-deltat/examples/lib/guest-mail";
import { nameAddress } from "@open-deltat/examples/lib/name-address";
import { accountNames } from "@open-deltat/examples/lib/names-live";
import { ownName } from "@open-deltat/examples/lib/own-name";
import { AccountName } from "@/components/names/account-name";
import { OwnName } from "@/components/names/own-name";
import { DashboardHeader } from "@/components/dashboard/dashboard-header";
import { SessionEnded } from "@/components/dashboard/session-ended";
import { CalendarList, type CalendarRow } from "@/components/dashboard/calendar-list";
import { BringOver } from "@/components/dashboard/bring-over";
import { OwnerMailChoice } from "@/components/dashboard/owner-mail-choice";
import { ConnectAgent } from "@/components/connect-agent";
import { AmbientBackground } from "@/components/ambient-background";

// The signed-in home: your calendars, bringing one over from elsewhere, and how to have your agent
// create one. A calendar from nothing is created only through the hosted MCP, never here. Only
// reachable when logged in: a genuinely signed-out visitor is sent straight to sign-in, while a
// present-but-unverifiable session shows a prompt (never a loop).

export const metadata = { title: "Dashboard" };

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const me = await whoAmI();
  const { error } = await searchParams;

  if (!me) {
    if (!authEnabled()) redirect("/");
    if (!(await hasSessionCookie())) redirect("/auth/login?returnTo=/dashboard");
    return <SessionEnded title="Your dashboard" returnTo="/dashboard" error={error} />;
  }

  const mine = await myBookables();
  const calendars: CalendarRow[] = await Promise.all(
    mine.map(async (b) => {
      const row = { id: b.id, name: b.name, timezone: b.timezone, open: b.notOpenYet === null };
      if (b.bookingMode !== "request") return { ...row, waiting: null };
      const inbox = await calendarMeetingRequests(b.id);
      return { ...row, waiting: inbox.ok ? inbox.value.filter((r) => r.status === "pending").length : null };
    })
  );

  const [mail, person] = await Promise.all([myOwnerMail(), getSessionPrincipal()]);
  const name = person && maySetUpCalendars(person.principalId) ? ownName() : null;
  const [before = "", after = ""] = (nameAddress("NAME").split("://")[1] ?? "").split("NAME");
  // In hours, because the server does not know what time it is where the owner is.
  const hoursWithoutMail = mail?.guestsWaitUntil ? Math.ceil((mail.guestsWaitUntil - Date.now()) / 3_600_000) : 0;

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 py-12 sm:px-6">
      <AmbientBackground />
      <DashboardHeader page="calendars" />

      {error ? (
        <p className="rounded-xl border border-dt-held/40 bg-dt-held-soft px-3.5 py-2.5 text-sm text-dt-held-ink">
          {error === "exchange_failed" || error === "state_mismatch" ? "Sign-in did not complete. Try again." : error}
        </p>
      ) : null}

      {hoursWithoutMail > 0 ? (
        <p className="rounded-xl border border-dt-held/40 bg-dt-held-soft px-3.5 py-2.5 text-sm text-pretty text-dt-held-ink">
          Today&apos;s {TYPED_A_DAY.owner.booked} confirmation emails to your guests are used up. For another {hoursWithoutMail === 1 ? "hour" : `${hoursWithoutMail} hours`} the
          booking page tells guests when no email will come. They can book as always.
        </p>
      ) : null}

      {name ? <OwnName state={name} /> : null}

      {calendars.length > 0 ? (
        <>
          <CalendarList calendars={calendars} />
          {person && accountNames.on() ? <AccountName mine={accountNames.mine(person.principalId)} before={before} after={after} /> : null}
          <OwnerMailChoice initial={mail} />
        </>
      ) : null}
      {person && maySetUpCalendars(person.principalId) ? <BringOver /> : null}
      <ConnectAgent />
    </main>
  );
}
