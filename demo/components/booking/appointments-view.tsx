import { plural } from "@open-deltat/examples/lib/booking-rules";
import { resourceIdsOf, type BookableRecord } from "@open-deltat/examples/lib/public-bookables";
import { myContact, myMeetingRequests } from "@open-deltat/examples/actions/meeting-requests";
import { authEnabled } from "@open-deltat/examples/lib/auth-session";
import { liveProtectedResourceMetadata } from "@open-deltat/examples/lib/mcp-live";
import { payments } from "@open-deltat/examples/lib/payments-live";
import { AppointmentsBooker } from "@/components/booking/appointments-booker";
import { AmbientBackground } from "@/components/ambient-background";
import { readVisitor } from "@/components/booking/visitor";

const intro = ({ bookingMode, rules }: BookableRecord, isOwner: boolean): string => {
  if (isOwner) return "This is your own calendar, so you book at once, whatever rules you set for others.";
  switch (bookingMode) {
    case "instant":
      return "Pick a time that works. Your slot is held while you confirm.";
    case "request":
      return "Ask for a time that works. The owner confirms each meeting; nothing is booked until they do.";
    case "soon":
      return `Pick a time that works. The owner confirms what starts within ${plural(rules.askWithinHours, "hour")}. Everything later is booked at once.`;
  }
};

// The `appointments` view of a calendar's public booking page: a month and the chosen day's free
// times, for whoever the visitor picks where the calendar has a list of people or rooms. A time the
// owner approves is asked for instead of booked.
export async function AppointmentsView({ record, pickedId, onTheirServer, under }: { record: BookableRecord; pickedId: string | null; onTheirServer?: boolean; under?: string }) {
  const visitor = await readVisitor(record.id, { onTheirServer });
  const asks = record.bookingMode !== "instant" && !visitor.isOwner;
  const [contact, requests] = asks && visitor.signedIn ? await Promise.all([myContact(), myMeetingRequests(record.id)]) : [null, []];
  const mcp = asks ? liveProtectedResourceMetadata() : null;
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-12">
      <AmbientBackground />
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{record.name}</h1>
        <p className="text-muted-foreground text-sm text-pretty">{intro(record, visitor.isOwner)}</p>
      </div>
      <AppointmentsBooker
        record={record}
        pickedId={pickedId}
        paidIds={resourceIdsOf(record).filter((id) => payments.takesPayment(id))}
        signInOn={authEnabled()}
        contact={contact}
        initialRequests={requests}
        under={under}
        {...visitor}
      />
      {mcp ? (
        <p className="text-muted-foreground text-xs">
          Using an AI assistant? Add <code>{mcp.resource}</code> as an MCP connector and ask it to request a meeting on
          calendar <code>{record.id}</code>.
        </p>
      ) : null}
    </main>
  );
}
