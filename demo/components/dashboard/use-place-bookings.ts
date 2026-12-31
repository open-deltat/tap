import { useCallback, useEffect, useState } from "react";
import { getCalendar } from "@open-deltat/examples/actions/my-bookables";
import type { ClosedTime } from "@open-deltat/examples/lib/closed-times";
import type { HeldSpan } from "@open-deltat/examples/lib/schedule-diff";
import { liveBookings, type LiveBooking } from "./live-booking";

/** The live bridge follows one resource and a place has many, so this asks instead. */
const REFRESH_MS = 10_000;

export type HeldItem = HeldSpan & { resourceId: string };

export interface PlaceNow {
  readonly bookings: LiveBooking[];
  readonly holds: HeldItem[];
  readonly closed: ClosedTime[];
}

/** What is booked, held and closed on a place and everything on it, as fresh as the last answer. */
export function usePlaceBookings(placeId: string, initial: PlaceNow) {
  const [seen, setSeen] = useState(initial);
  const [now, setNow] = useState(() => Date.now());

  const refresh = useCallback(async () => {
    const fresh = await getCalendar(placeId).catch(() => null); // keep what is shown; the next round asks again
    setNow(Date.now());
    if (fresh?.ok) setSeen({ bookings: liveBookings(fresh.value), holds: fresh.value.holds, closed: fresh.value.closed });
  }, [placeId]);
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  return { ...seen, now, refresh };
}
