import type { Booking } from "@open-deltat/client";
import { useEffect, useMemo, useRef, useState } from "react";
import { wsUrl } from "./use-websocket";

/** What the visitor picked: one id for each place, so three seats at the bar are the bar three times. */
export interface Picked {
  readonly places: readonly string[];
  readonly start: number;
  readonly end: number;
}

export interface HeldFor {
  /** When it runs out, on the visitor's clock. */
  readonly until: number;
  readonly forMs: number;
}

/** "taken": somebody was faster. "over": the visitor took too long. */
export type LostHold = "taken" | "over";

/** crypto.randomUUID is missing on a page that comes over plain http, like a phone's in the same network. */
const newPage = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
const keyOf = (picked: Picked | null) => (picked ? JSON.stringify([picked.places, picked.start, picked.end]) : null);

/**
 * Holds what is picked, in Δt, from the moment it is picked: nobody else can book it meanwhile.
 * Picking something else moves the hold, and picking nothing or leaving the page gives it back. Show
 * it as held right away. When that turns out wrong, `onLost` says so.
 *
 * `page` names this page to the server, which leaves its own hold out of what it reads for it.
 */
export function useHold(picked: Picked | null, onLost: (why: LostHold) => void) {
  const [page] = useState(newPage);
  /** Null until Δt has confirmed the hold. */
  const [held, setHeld] = useState<HeldFor | null>(null);
  const onLostRef = useRef(onLost);
  onLostRef.current = onLost;

  const line = useMemo(() => {
    let ws: WebSocket | null = null;
    let waiting: string[] = [];
    let asked = 0;
    /** The question that asked for what is held now. Answers to earlier ones are no news. */
    let heldAsk = 0;
    let heldKey: string | null = null;
    let runsOut: ReturnType<typeof setTimeout> | undefined;
    let booking: { readonly ask: number; readonly resolve: (bookings: Booking[]) => void; readonly reject: (err: Error) => void } | null = null;

    const forget = () => {
      heldKey = null;
      clearTimeout(runsOut);
      setHeld(null);
    };
    const lose = (why: LostHold) => {
      const isHeld = heldKey !== null;
      forget();
      if (isHeld) onLostRef.current(why);
    };
    const fail = (message: string) => {
      booking?.reject(new Error(message));
      booking = null;
    };

    const hear = (event: MessageEvent) => {
      const answer = JSON.parse(String(event.data));
      if (answer.type === "confirmed" && booking?.ask === answer.ask) {
        forget();
        booking?.resolve(answer.bookings);
        booking = null;
      }
      if (answer.type === "held" && answer.ask === heldAsk) {
        setHeld({ until: Date.now() + answer.forMs, forMs: answer.forMs });
        clearTimeout(runsOut);
        runsOut = setTimeout(() => lose("over"), answer.forMs);
      }
      if (answer.type === "error" && !(answer.ask < heldAsk)) {
        if (booking) {
          forget();
          fail(answer.message);
        } else lose("taken");
      }
    };

    const send = (message: object) => {
      const text = JSON.stringify(message);
      if (!ws) {
        const opened = new WebSocket(wsUrl());
        ws = opened;
        opened.onmessage = hear;
        opened.onopen = () => {
          for (const early of waiting) opened.send(early);
          waiting = [];
        };
        opened.onclose = () => {
          if (ws !== opened) return;
          ws = null;
          waiting = [];
          fail("The connection broke off. Look whether it is booked, then try again.");
          lose("over");
        };
      }
      if (ws.readyState === WebSocket.OPEN) ws.send(text);
      else waiting.push(text);
    };

    const hold = (what: Picked | null) => {
      const key = keyOf(what);
      if (key === heldKey) return;
      setHeld(null);
      clearTimeout(runsOut);
      heldKey = key;
      asked += 1;
      heldAsk = asked;
      send(what ? { type: "hold", ...what, page, ask: asked } : { type: "release" });
    };

    return {
      hold,
      /** Books it out of the hold in one step, so there is no moment in which somebody else gets it. */
      book: (what: Picked, label: string) => {
        hold(what);
        asked += 1;
        const ask = asked;
        return new Promise<Booking[]>((resolve, reject) => {
          booking = { ask, resolve, reject };
          send({ type: "confirm", label, ask });
        });
      },
      close: () => {
        const open = ws;
        ws = null;
        waiting = [];
        forget();
        open?.close();
      },
    };
  }, [page]);

  const key = keyOf(picked);
  // The key says all there is about what was picked.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => line.hold(picked), [line, key]);
  useEffect(() => line.close, [line]);

  return { page, held, book: line.book };
}
