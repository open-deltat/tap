import Link from "next/link";
import { redirect } from "next/navigation";
import { Button } from "@open-deltat/examples/components/ui/button";
import { myBookables, myOwnerMail, whoAmI } from "@open-deltat/examples/actions/my-bookables";
import { calendarMeetingRequests } from "@open-deltat/examples/actions/meeting-requests";
import { maySetUpCalendars } from "@open-deltat/examples/lib/accounts-live";
import { authEnabled, getSessionPrincipal, hasSessionCookie } from "@open-deltat/examples/lib/auth-session";
import { EXAMPLE_PLAN } from "@open-deltat/examples/lib/example-business";
import { TYPED_A_DAY } from "@open-deltat/examples/lib/guest-mail";
import { formatMoney } from "@open-deltat/examples/lib/money";
import { nameAddress } from "@open-deltat/examples/lib/name-address";
import { accountNames } from "@open-deltat/examples/lib/names-live";
import { guestsComeTo, ownName } from "@open-deltat/examples/lib/own-name";
import { isListed } from "@open-deltat/examples/lib/place-times";
import type { BookableRecord } from "@open-deltat/examples/lib/public-bookables";
import { SITE } from "@/lib/seo";
import { AccountName } from "@/components/names/account-name";
import { OwnName } from "@/components/names/own-name";
import { DashboardHeader } from "@/components/dashboard/dashboard-header";
import { SessionEnded } from "@/components/dashboard/session-ended";
import { CalendarList, type CalendarRow } from "@/components/dashboard/calendar-list";
import { BringOver } from "@/components/dashboard/bring-over";
import { OwnerMailChoice } from "@/components/dashboard/owner-mail-choice";
import { PlanPicture } from "@/components/create/start-card";
import { StartFrom } from "@/components/create/start-from";
import { ExampleGroup } from "@/components/example/example-group";
import { OpenExample } from "@/components/example/open-example";
import { ConnectAgent } from "@/components/connect-agent";
import { TakeOut } from "@/components/export/take-out";
import { AmbientBackground } from "@/components/ambient-background";

// The signed-in home: your calendars, and the ways to another one. Only reachable when logged in: a
// genuinely signed-out visitor is sent straight to sign-in, while a present-but-unverifiable session
// shows a prompt (never a loop).

export const metadata = { title: "Dashboard" };

/** All of an example is in one time zone, so its rows say what else sets them apart. */
const exampleAbout = (record: BookableRecord): string => {
  if (isListed(record)) return record.floor.items.map((i) => i.name).join(", ");
  if (record.floor) return `${record.floor.items.length} tables and seats on a floor plan`;
  if (record.priceCents) return `${formatMoney(record.priceCents, record.currency)} each`;
  return record.bookingMode === "request" ? "You approve each booking" : "Booked separately";
};

async function rowOf(record: BookableRecord): Promise<CalendarRow> {
  const inbox = record.bookingMode !== "instant" ? await calendarMeetingRequests(record.id) : null;
  return {
    id: record.id,
    name: record.name,
    about: record.example ? exampleAbout(record) : record.timezone.replaceAll("_", " "),
    link: record.example ? null : `${guestsComeTo() ?? SITE.url}/b/${record.id}`,
    waiting: inbox?.ok ? inbox.value.filter((r) => r.status === "pending").length : null,
    open: record.notOpenYet === null,
    prepared: record.notOpenYet === "prepared",
  };
}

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

  const person = await getSessionPrincipal();
  const mayCreate = person !== null && maySetUpCalendars(person.principalId);
  const mine = await Promise.all((await myBookables()).map(async (record) => ({ record, row: await rowOf(record) })));
  const calendars = mine.filter(({ record }) => !record.example).map(({ row }) => row);
  // As they were made, so the restaurant comes first.
  const example = mine.filter(({ record }) => record.example).reverse();

  const mail = await myOwnerMail();
  const name = mayCreate ? ownName() : null;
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
          {mayCreate ? (
            <Button asChild className="-my-2 h-11 self-start rounded-full px-5">
              <Link href="/new">Create a calendar</Link>
            </Button>
          ) : null}
          <CalendarList calendars={calendars} />
          {person && accountNames.on() ? <AccountName mine={accountNames.mine(person.principalId)} before={before} after={after} /> : null}
          <OwnerMailChoice initial={mail} />
        </>
      ) : null}
      {mayCreate && calendars.length === 0 ? <StartFrom title="Create your first calendar" /> : null}
      {example.length > 0 ? <ExampleGroup calendars={example} /> : mayCreate && EXAMPLE_PLAN ? <OpenExample picture={<PlanPicture plan={EXAMPLE_PLAN} />} /> : null}
      {mayCreate ? <BringOver /> : null}
      {calendars.length > 0 ? (
        <section className="flex flex-col gap-2" aria-labelledby="take-out">
          <h2 id="take-out" className="text-[15px] font-semibold text-dt-ink">
            Take your calendars with you
          </h2>
          <TakeOut>{calendars.length === 1 ? "Download my calendar" : `Download all ${calendars.length} calendars`}</TakeOut>
        </section>
      ) : null}
      <ConnectAgent folded={mayCreate} />
    </main>
  );
}
