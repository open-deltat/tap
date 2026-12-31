import type { DrawnPlace } from "@open-deltat/examples/lib/place-times";
import { payments } from "@open-deltat/examples/lib/payments-live";
import { AmbientBackground } from "@/components/ambient-background";
import { PlaceBooker } from "./place-booker";
import { readVisitor } from "./visitor";

// The public booking page of a calendar with a floor plan: a time, and the room as it is with what
// is free then.
export async function PlaceView({ place, pickedId, onTheirServer, under }: { place: DrawnPlace; pickedId: string | null; onTheirServer?: boolean; under?: string }) {
  const visitor = await readVisitor(place.id, { onTheirServer });
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-8 sm:px-6 sm:py-10">
      <AmbientBackground />
      <h1 className="text-2xl font-semibold tracking-tight text-balance [overflow-wrap:anywhere]">{place.name}</h1>
      <PlaceBooker
        place={place}
        pickedId={pickedId}
        paidIds={place.floor.items.map((i) => i.id).filter((id) => payments.takesPayment(id))}
        under={under}
        {...visitor}
      />
    </main>
  );
}
