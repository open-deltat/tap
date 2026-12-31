import { useEffect, useRef, useState } from "react";

interface SubscribeOptions {
  type: "subscribe";
  resourceId: string;
  /** Which tenant the resource lives in. Omitted = the demo tenant (the examples' default). */
  database?: string;
  /** Something on the calendar changed. The bridge never says what (a kernel notification carries
   *  hold ids, which are authority), so read again through your own path. */
  onChange: () => void;
}

/** "live" = streaming; "expiring" = it will pause soon, because nobody has touched the page for a
 *  while; "paused" = it did, until somebody touches it again; "connecting" = (re)opening after a
 *  genuine drop. */
export type StreamStatus = "connecting" | "live" | "expiring" | "paused";

export interface StreamControl {
  status: StreamStatus;
}

/** The server closes every stream with this code after some minutes, so that a forgotten page costs it
 *  nothing. Somebody using the page gets another one at once; an unused page waits. */
const POLICY_CLOSE = 4002;
const SIGNS_OF_LIFE = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart", "focus"] as const;
/** As long as the server keeps a stream. */
const AWAY_AFTER_MS = 5 * 60_000;

export function wsUrl(): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/ws`;
}

export function useWebSocket(options: SubscribeOptions | null): StreamControl {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [status, setStatus] = useState<StreamStatus>("connecting");
  // Whatever changed while the stream was closed was never announced, so the next opening reads again.
  const hasMissed = useRef(false);

  useEffect(() => {
    if (!options) return;
    const resourceId = options.resourceId;
    let cancelled = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let ws: WebSocket;
    let isPaused = false;
    let lastSeen = Date.now();
    const isThere = () => document.visibilityState === "visible" && Date.now() - lastSeen < AWAY_AFTER_MS;

    const connect = () => {
      ws = new WebSocket(wsUrl());

      ws.onopen = () => {
        attempt = 0;
        setStatus("live");
        ws.send(
          JSON.stringify({
            type: "subscribe",
            resourceId,
            ...(optionsRef.current?.database ? { database: optionsRef.current.database } : {}),
          })
        );
        if (hasMissed.current) optionsRef.current?.onChange();
        hasMissed.current = false;
      };

      ws.onmessage = (e) => {
        try {
          const data = JSON.parse(e.data);
          if (data.type === "__expiring") { if (!isThere()) setStatus("expiring"); return; }
          if (data.type === "__closing") return; // a close event follows immediately
          if (data.type === "changed") optionsRef.current?.onChange();
        } catch {}
      };

      // A genuine drop (HMR, sleep/wake) reconnects with capped backoff so live updates resume without
      // hammering on a flapping connection.
      ws.onclose = (ev) => {
        if (cancelled) return;
        hasMissed.current = true;
        if (ev.code === POLICY_CLOSE) {
          // Whoever is there sees no change: the next stream is open in a moment.
          if (isThere()) return connect();
          isPaused = true;
          setStatus("paused");
          return;
        }
        setStatus("connecting");
        const delay = Math.min(1000 * 2 ** attempt, 15000);
        attempt += 1;
        reconnectTimer = setTimeout(connect, delay);
      };
    };

    const onSeen = () => {
      if (document.visibilityState !== "visible") return;
      lastSeen = Date.now();
      if (!isPaused) return;
      isPaused = false;
      setStatus("connecting");
      connect();
    };

    // Nothing is said about it: watching something else instead, as the visitor picks another screen,
    // is not the page dropping out.
    connect();
    for (const sign of SIGNS_OF_LIFE) window.addEventListener(sign, onSeen, { passive: true });
    document.addEventListener("visibilitychange", onSeen);

    return () => {
      cancelled = true;
      for (const sign of SIGNS_OF_LIFE) window.removeEventListener(sign, onSeen);
      document.removeEventListener("visibilitychange", onSeen);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws.close();
    };
  }, [options?.resourceId, options?.database]);

  return { status };
}
