import type { BookableRecord } from "@open-deltat/examples/lib/public-bookables";
import { myContact, myMeetingRequests } from "@open-deltat/examples/actions/meeting-requests";
import { authEnabled, getSessionPrincipal } from "@open-deltat/examples/lib/auth-session";
import { liveProtectedResourceMetadata } from "@open-deltat/examples/lib/mcp-live";
import { payments } from "@open-deltat/examples/lib/payments-live";
import { AppointmentsBooker } from "@/components/booking/appointments-booker";
import { pageHref } from "@/components/booking/booker-refusal";
import { MeetingRequester } from "@/components/booking/meeting-requester";
import { AmbientBackground } from "@/components/ambient-background";
import { readVisitor } from "@/components/booking/visitor";

// The `appointments` view of a calendar's public booking page: a month and the chosen day's free
// times. A calendar that takes meeting requests asks instead of booking.
export async function AppointmentsView({ record, onTheirServer, under }: { record: BookableRecord; onTheirServer?: boolean; under?: string }) {
  if (record.bookingMode === "request") {
    const signedIn = (await getSessionPrincipal()) !== null;
    const signInHref = signedIn || !authEnabled() ? null : `/auth/login?returnTo=${encodeURIComponent(pageHref(record.id, under))}`;
    const [contact, requests] = signedIn ? await Promise.all([myContact(), myMeetingRequests(record.id)]) : [null, []];
    const mcp = liveProtectedResourceMetadata();
    return (
      <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-12">
        <AmbientBackground />
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">{record.name}</h1>
          <p className="text-muted-foreground text-sm">
            Ask for a time that works. The owner confirms each meeting; nothing is booked until they do.
          </p>
        </div>
        <MeetingRequester record={record} signInHref={signInHref} contact={contact} initialRequests={requests} />
        {mcp ? (
          <p className="text-muted-foreground text-xs">
            Using an AI assistant? Add <code>{mcp.resource}</code> as an MCP connector and ask it to request a meeting on
            calendar <code>{record.id}</code>.
          </p>
        ) : null}
      </main>
    );
  }

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-12">
      <AmbientBackground />
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{record.name}</h1>
        <p className="text-muted-foreground text-sm">Pick a time that works. Your slot is held while you confirm.</p>
      </div>
      <AppointmentsBooker record={record} paidByCard={payments.takesPayment(record.id)} under={under} {...await readVisitor({ onTheirServer })} />
    </main>
  );
}
