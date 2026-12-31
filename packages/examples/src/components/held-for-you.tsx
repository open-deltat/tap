"use client";

import { Clock } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@open-deltat/shared/utils";
import type { HeldFor } from "../hooks/use-hold";

/** How long what was picked stays theirs, as a clock and as a bar that runs out. `held` is null until Δt has confirmed it. */
export function HeldForYou({ what = "Held for you", held, className }: { what?: string; held: HeldFor | null; className?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!held) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [held]);
  const left = held ? Math.min(held.forMs, Math.max(0, held.until - now)) : 0;
  const seconds = Math.ceil(left / 1000);
  return (
    <div className={cn("relative flex items-center gap-2 bg-dt-ink text-[14px] font-semibold text-dt-on-ink", className)}>
      <Clock aria-hidden className="size-4 shrink-0" strokeWidth={2.5} />
      {what}
      {held && (
        <>
          <span role="timer" className="ml-auto tabular-nums">
            {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
          </span>
          <span aria-hidden style={{ transform: `scaleX(${left / held.forMs})` }} className="absolute inset-x-0 bottom-0 h-1 origin-left bg-dt-accent" />
        </>
      )}
    </div>
  );
}
