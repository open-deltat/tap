"use client";

import { useEffect, useRef } from "react";
import { readAsked, withAsked } from "@open-deltat/examples/lib/asked";
import type { PickedInFrame } from "@open-deltat/examples/hooks/use-address";

const isPicked = (data: unknown): data is PickedInFrame => typeof data === "object" && data !== null && "picked" in data && typeof data.picked === "string";

/** An example in a frame. What is picked in it goes into this page's address, which is the one people copy. */
export function ExampleFrame({ src, height, title }: { src: string; height: number; title: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    function onMessage({ origin, source, data }: MessageEvent<unknown>) {
      if (origin !== window.location.origin || source !== frame.current?.contentWindow || !isPicked(data)) return;
      const { pathname, search, hash } = window.location;
      const next = withAsked(search, readAsked(Object.fromEntries(new URLSearchParams(data.picked))));
      if (next !== search) window.history.replaceState(null, "", `${pathname}${next}${hash}`);
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
  return <iframe ref={frame} src={src} width="100%" height={height} style={{ border: 0 }} loading="lazy" title={title} className="block" />;
}
