import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPublicBookable } from "@open-deltat/examples/actions/public-bookables";
import { BookableView } from "@/components/booking/bookable-view";

// Calendars made by people's agents are never indexed. Their titles are user-supplied text on our
// domain, so indexing them would make creating calendars worth abusing for links rather than for
// bookings, and it would put moderation of other people's words on the critical path.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default async function BookablePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ seen?: string }> }) {
  const { id } = await params;
  const { seen } = await searchParams;
  const record = await getPublicBookable(id);
  if (!record) notFound();
  return <BookableView record={record} seen={seen} />;
}
