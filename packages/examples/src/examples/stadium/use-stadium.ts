"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { toLocalDateString } from "@open-deltat/shared/time";
import { useWebSocket } from "../../hooks/use-websocket";
import { openStadium, readSeats, type OpenStadium, type Show } from "./read";
import type { StandSeats } from "./seat-states";

/** The stadium's shows and who sits where, kept up to date while the page is open. */
export function useStadium() {
  const [stadium, setStadium] = useState<OpenStadium | null>(null);
  const [show, setShow] = useState<Show | null>(null);
  const [seats, setSeats] = useState<(StandSeats | null)[] | null>(null);
  // Which question was asked last: an answer to an older one must not overwrite a newer one's.
  const asked = useRef(0);

  useEffect(() => {
    openStadium(new Date(`${toLocalDateString(new Date())}T00:00`).getTime())
      .then((opened) => {
        setStadium(opened);
        setShow(opened.shows[0] ?? null);
        setSeats(opened.seats);
      })
      .catch(() => toast.error("Failed to connect to Δt. Is it running?"));
  }, []);

  const read = useCallback(async (of: Show) => {
    const question = ++asked.current;
    const answer = await readSeats(of);
    if (question === asked.current) setSeats(answer);
  }, []);

  const choose = useCallback(
    (next: Show) => {
      setShow(next);
      setSeats(null);
      read(next).catch(() => toast.error("Failed to connect to Δt. Is it running?"));
    },
    [read],
  );

  // Any booking on any stand reaches the stadium itself, so this one subscription hears them all.
  // A burst (our own batch, several people at once) becomes one read, for the show on screen then.
  const showNow = useRef(show);
  showNow.current = show;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onChange = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      // The next change, or the next show picked, reads again.
      if (showNow.current) read(showNow.current).catch(() => {});
    }, 200);
  }, [read]);
  useEffect(() => () => clearTimeout(timer.current), []);
  useWebSocket(stadium ? { type: "subscribe", resourceId: stadium.rootId, onChange } : null);

  return { stadium, show, seats, choose, read };
}
