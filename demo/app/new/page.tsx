import type { Metadata } from "next";
import { getSessionPrincipal, authEnabled } from "@open-deltat/examples/lib/auth-session";
import { maySetUpCalendars } from "@open-deltat/examples/lib/accounts-live";
import { ALLOWED_SLOT_MINUTES } from "@open-deltat/examples/lib/bookable-service";
import { DEFAULT_DAYS_AHEAD } from "@open-deltat/examples/lib/booking-rules";
import { calendarZones } from "@open-deltat/examples/lib/my-calendars";
import { ALLOWED_CURRENCIES } from "@open-deltat/examples/lib/owned-calendar-service";
import { publicBaseUrl } from "@open-deltat/examples/lib/public-base-url";
import { MAX_BOOKABLE_NAME_LENGTH } from "@open-deltat/examples/lib/public-bookables";
import { startingPoints } from "@open-deltat/examples/lib/starting-points";
import { AmbientBackground } from "@/components/ambient-background";
import { ConnectAgent, MCP_URL } from "@/components/connect-agent";
import { CreateCalendar } from "@/components/create/create-calendar";
import { JsonLd } from "@/components/json-ld";
import { pageMetadata, webPageLd, SITE } from "@/lib/seo";

const SEO = {
  title: "Create a calendar",
  description:
    "Start from an example such as appointments, a restaurant or a class, change what you like, and get a calendar with its own booking link in under a minute.",
  path: "/new",
};

export const metadata: Metadata = pageMetadata(SEO);

export default async function NewCalendarPage() {
  const person = await getSessionPrincipal();
  // On somebody's own site only its owners set up calendars, and without sign-in nobody can own one.
  const mayCreate = person ? maySetUpCalendars(person.principalId) : authEnabled();
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-8 sm:px-6 sm:py-12">
      <JsonLd graph={[webPageLd(SEO)]} />
      <AmbientBackground />
      {mayCreate ? (
        <>
          <h1 className="text-balance text-[1.75rem] font-semibold tracking-[-0.02em] text-dt-ink">Create a calendar</h1>
          <CreateCalendar
            points={startingPoints()}
            signedIn={person !== null}
            siteHost={new URL(publicBaseUrl ?? SITE.url).host}
            mcpUrl={MCP_URL}
            limits={{
              slotMinutes: ALLOWED_SLOT_MINUTES,
              nameLength: MAX_BOOKABLE_NAME_LENGTH,
              currencies: ALLOWED_CURRENCIES,
              zones: calendarZones(),
              horizonDays: DEFAULT_DAYS_AHEAD,
            }}
          />
        </>
      ) : (
        <ConnectAgent as="h1" />
      )}
    </main>
  );
}
