"use client";

import { useEffect, useMemo, useState } from "react";
import { dayBounds } from "@open-deltat/shared/time";
import { useAddress, useAsked } from "../../hooks/use-address";
import { useView } from "../../hooks/use-view";
import { useWebSocket } from "../../hooks/use-websocket";
import { readSeats, type OpenStadium, type Show, type ShowSeats } from "./read";
import { unpackCells, type StandSeats } from "./seat-states";

/** The shows of the visitor's day and who sits where, kept up to date while the page is open. */
export function useStadium(first: OpenStadium) {
  const { askedAt, rootId } = first;
  const asked = useAsked();
  const [shows] = useState(() => {
    const { dayStart, dayEnd } = dayBounds(new Date(askedAt ?? Date.now()));
    return first.shows.filter((s) => s.start >= dayStart && s.start < dayEnd);
  });
  const [show, choose] = useState<Show | null>(() => shows.find((s) => s.start === asked.at) ?? shows[0] ?? null);
  // The first kick-off of the day is what anybody gets, so it stays out of the address.
  useAddress({ at: show && show.start !== shows[0]?.start ? show.start : null });

  const [shown, refresh] = useView<ShowSeats>(first, async (now) => (show ? readSeats(show.start) : now));
  // The seats of another show are never drawn as this one's, however late they arrive.
  const isShown = show !== null && shown.start === show.start;
  useEffect(() => {
    if (show && !isShown) void refresh();
  }, [show, isShown, refresh]);
  const seats = useMemo(
    () => (isShown ? shown.seats.map((s): StandSeats | null => s && { taken: unpackCells(s.taken), mine: unpackCells(s.mine) }) : null),
    [isShown, shown],
  );

  // Any booking on any stand reaches the stadium itself, so this one subscription hears them all.
  useWebSocket({ type: "subscribe", resourceId: rootId, onChange: refresh });

  return { shows, show, seats, choose, refresh };
}
