import { notFound } from "next/navigation";
import { callerIp } from "@open-deltat/examples/lib/caller";
import { farId, readFarId } from "@open-deltat/examples/lib/far-id";
import { accountNames, farBookings } from "@open-deltat/examples/lib/names-live";
import { isDrawn } from "@open-deltat/examples/lib/place-times";
import { AmbientBackground } from "@/components/ambient-background";
import { AppointmentsView } from "@/components/booking/appointments-view";
import { BookableView } from "@/components/booking/bookable-view";
import { PlaceView } from "@/components/booking/place-view";
import { NotNow } from "@/components/names/not-now";

/** Why nothing can be booked through this address, for a calendar where that is so. */
const NOT_THROUGH_HERE = {
  card: "Times here are paid by card when you book, and that does not work through this address yet. Ask them directly to book one.",
  requests: "Here you ask for a time and they confirm it, and that does not work through this address yet. Ask them directly.",
  people: "Here you pick a person or room, and that does not work through this address yet. Ask them directly.",
} as const;

// The same booking page as /b/<id>, for a calendar on somebody's own server, or on this site when the
// name is an account's.
export default async function NameBookingPage({ params }: { params: Promise<{ name: string; id: string }> }) {
  const { name, id } = await params;
  const account = accountNames.accountOf(name);
  if (account) {
    const ours = accountNames.calendar(account, id);
    if (!ours) notFound();
    return <BookableView record={ours} under={name} />;
  }
  const far = readFarId(farId(name, id));
  if (!far) notFound();
  const found = await farBookings.calendar(far, await callerIp());
  if (!found.ok) {
    if (found.why === "unavailable") notFound();
    return <NotNow name={name} why={found.why} href={`/at/${name}/b/${id}`} />;
  }
  if (found.value === null) notFound();
  const { record, pickedId, through } = found.value;
  if (through !== "here") {
    return (
      <main className="mx-auto flex w-full max-w-xl flex-col gap-4 px-4 py-16 sm:px-6">
        <AmbientBackground />
        <h1 className="text-[1.75rem] font-semibold tracking-[-0.02em] text-balance text-dt-ink [overflow-wrap:anywhere]">{record.name}</h1>
        <p className="text-pretty text-dt-ink-2">{NOT_THROUGH_HERE[through]}</p>
      </main>
    );
  }
  return isDrawn(record) ? <PlaceView place={record} pickedId={pickedId} onTheirServer /> : <AppointmentsView record={record} pickedId={null} onTheirServer />;
}
