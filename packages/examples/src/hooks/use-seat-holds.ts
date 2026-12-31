"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { HeldFor } from "./use-hold";
import { wsUrl } from "./use-websocket";

type Slot = { start: number; end: number };

/**
 * Owns the per-seat hold lifecycle for the seat booker. A selected seat is exactly one open hold
 * WebSocket: opening the socket asks the server to place the hold, closing it releases the hold.
 * `selectedSeats` and the socket map are therefore kept in lockstep, so callers read selection from
 * here rather than tracking holds separately. `onOver` is told of a seat whose hold ran out.
 */
export function useSeatHolds(onOver?: (seatId: string) => void) {
  const holdWsRef = useRef(new Map<string, WebSocket>());
  const [selectedSeats, setSelectedSeats] = useState<Set<string>>(new Set());
  /** By seat, once Δt has confirmed it. */
  const [holds, setHolds] = useState<ReadonlyMap<string, HeldFor>>(new Map());
  const runOuts = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const onOverRef = useRef(onOver);
  onOverRef.current = onOver;

  const forget = useCallback((seatId: string) => {
    clearTimeout(runOuts.current.get(seatId));
    holdWsRef.current.delete(seatId);
    setSelectedSeats((prev) => {
      const next = new Set(prev);
      next.delete(seatId);
      return next;
    });
    setHolds((prev) => new Map([...prev].filter(([id]) => id !== seatId)));
  }, []);

  // Stable so effects that reset on venue/date/slot changes can depend on it without re-running.
  const clearSelection = useCallback(() => {
    for (const ws of holdWsRef.current.values()) ws.close();
    holdWsRef.current.clear();
    for (const timer of runOuts.current.values()) clearTimeout(timer);
    setSelectedSeats(new Set());
    setHolds(new Map());
  }, []);

  // A hold lives only as long as its socket, so close every socket when the booker unmounts.
  useEffect(() => clearSelection, [clearSelection]);

  function toggleSeat(seatId: string, slot: Slot) {
    if (selectedSeats.has(seatId)) {
      holdWsRef.current.get(seatId)?.close();
      forget(seatId);
      return;
    }

    const ws = new WebSocket(wsUrl());
    // A socket we closed ourselves is no longer the one in the map, and has nothing more to say.
    const isOurs = () => holdWsRef.current.get(seatId) === ws;
    const over = () => {
      if (!isOurs()) return;
      forget(seatId);
      ws.close();
      onOverRef.current?.(seatId);
    };
    ws.onopen = () => {
      ws.send(
        JSON.stringify({ type: "hold", places: [seatId], start: slot.start, end: slot.end })
      );
    };
    // The server closes a stream after some minutes, and the hold goes with it. A failed one closes too.
    ws.onclose = over;
    // The server rejects a hold as a {type:"error"} MESSAGE (not a transport error), so onerror
    // never fires for it. Without this, the optimistic green selection stays even though no hold
    // exists, a phantom-held seat whose later Book then fails.
    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(String(event.data));
        if (data?.type === "held" && isOurs()) {
          setHolds((prev) => new Map(prev).set(seatId, { until: Date.now() + data.forMs, forMs: data.forMs }));
          clearTimeout(runOuts.current.get(seatId));
          runOuts.current.set(seatId, setTimeout(over, data.forMs));
        }
        if (data?.type === "error") {
          forget(seatId);
          ws.close();
          toast.error("That seat was just taken");
        }
      } catch {
        // non-JSON / deltat event frame, ignore
      }
    };
    holdWsRef.current.set(seatId, ws);
    setSelectedSeats((prev) => new Set(prev).add(seatId));
  }

  /** The hold that runs out first, which is how long the seats are all still theirs. */
  const held = [...holds.values()].reduce<HeldFor | null>((soonest, h) => (soonest && soonest.until <= h.until ? soonest : h), null);

  return { selectedSeats, held, toggleSeat, clearSelection };
}
