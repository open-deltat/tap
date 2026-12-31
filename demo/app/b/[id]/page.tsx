import type { Metadata } from "next";
import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { getPublicBookable } from "@open-deltat/examples/actions/public-bookables";
import type { Display } from "@open-deltat/examples/lib/calendar-displays";
import { isDrawn, isListed } from "@open-deltat/examples/lib/place-times";
import type { BookableRecord } from "@open-deltat/examples/lib/public-bookables";
import { AppointmentsView } from "@/components/booking/appointments-view";
import { NotOpenYet } from "@/components/booking/not-open-yet";
import { PlaceView } from "@/components/booking/place-view";
import { SeenElsewhere } from "@/components/booking/seen-elsewhere";
import { ExampleBar } from "@/components/example/example-bar";

// Calendars people make are never indexed. Their titles are user-supplied text on our
// domain, so indexing them would make creating calendars worth abusing for links rather than for
// bookings, and it would put moderation of other people's words on the critical path.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

// One renderer per view on the list in calendar-displays.ts. Typed over that list, so a view added
// there without a renderer here does not compile.
const VIEWS: Record<Display, (props: { record: BookableRecord; pickedId: string | null }) => Promise<ReactNode>> = {
  appointments: AppointmentsView,
};

export default async function BookablePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ seen?: string }> }) {
  const { id } = await params;
  const { seen } = await searchParams;
  const record = await getPublicBookable(id);
  if (!record) notFound();
  // The link of one table, seat, person or room opens the whole place, with that one picked out.
  const place = record.partOf === null ? record : await getPublicBookable(record.partOf);
  const { name, notOpenYet, example } = place ?? record;
  if (notOpenYet) return <NotOpenYet name={name} />;
  const pickedId = record.partOf === null ? null : record.id;
  if (isDrawn(place)) {
    return (
      <>
        {example ? <ExampleBar id={place.id} /> : null}
        <PlaceView place={place} pickedId={pickedId} />
      </>
    );
  }
  const shown = isListed(place) ? place : record;
  const View = VIEWS[shown.display];
  return (
    <>
      {example ? <ExampleBar id={shown.id} /> : null}
      <SeenElsewhere seen={seen} priceCents={record.priceCents} currency={record.currency} />
      <View record={shown} pickedId={pickedId} />
    </>
  );
}
