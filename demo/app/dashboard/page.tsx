import { redirect } from "next/navigation";
import { myBookables, myOwnerMail, whoAmI } from "@open-deltat/examples/actions/my-bookables";
import { calendarMeetingRequests } from "@open-deltat/examples/actions/meeting-requests";
import { authEnabled, hasSessionCookie } from "@open-deltat/examples/lib/auth-session";
import { DashboardHeader } from "@/components/dashboard/dashboard-header";
import { SessionEnded } from "@/components/dashboard/session-ended";
import { CalendarList, type CalendarRow } from "@/components/dashboard/calendar-list";
import { OwnerMailChoice } from "@/components/dashboard/owner-mail-choice";
import { ConnectAgent } from "@/components/connect-agent";
import { AmbientBackground } from "@/components/ambient-background";

// The signed-in home: your calendars, and how to have your agent create one. Calendars are created
// only through the hosted MCP, never here. Only reachable when logged in: a genuinely signed-out
// visitor is sent straight to sign-in, while a present-but-unverifiable session shows a prompt
// (never a loop).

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
      if (b.bookingMode !== "request") return { id: b.id, name: b.name, timezone: b.timezone, waiting: null };
      const inbox = await calendarMeetingRequests(b.id);
      return { id: b.id, name: b.name, timezone: b.timezone, waiting: inbox.ok ? inbox.value.filter((r) => r.status === "pending").length : null };
    })
  );

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 py-12 sm:px-6">
      <AmbientBackground />
      <DashboardHeader page="calendars" />

      {error ? (
        <p className="rounded-xl border border-dt-held/40 bg-dt-held-soft px-3.5 py-2.5 text-sm text-dt-held-ink">
          {error === "exchange_failed" || error === "state_mismatch" ? "Sign-in did not complete. Try again." : error}
        </p>
      ) : null}

      {calendars.length > 0 ? (
        <>
          <CalendarList calendars={calendars} />
          <OwnerMailChoice initial={await myOwnerMail()} />
        </>
      ) : null}
      <ConnectAgent />
    </main>
  );
}
