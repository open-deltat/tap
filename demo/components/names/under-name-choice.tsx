"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { showUnderName } from "@open-deltat/examples/actions/my-bookables";

/** Whether the page of the owner's short name shows this calendar. One in search is on it anyway. */
export function UnderNameChoice({ id, initial, inSearch, address }: { id: string; initial: boolean; inSearch: boolean; address: string }) {
  const [shown, setShown] = useState(initial);
  const [pending, start] = useTransition();

  /** Shown at once, and put back if the server could not do it. */
  const choose = (next: boolean) => {
    setShown(next);
    start(async () => {
      const saved = await showUnderName(id, next).catch(() => ({ ok: false, error: "We could not reach the server. Try again." }) as const);
      if (saved.ok) return;
      setShown(!next);
      toast.error(saved.error);
    });
  };

  return (
    <label className={`flex max-w-xl items-start gap-3 max-sm:min-h-11 ${inSearch ? "" : "cursor-pointer"}`}>
      <input type="checkbox" checked={shown || inSearch} disabled={pending || inSearch} onChange={(e) => choose(e.target.checked)} className="accent-primary mt-0.5 size-4" />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-medium [overflow-wrap:anywhere]">Show it at {address}</span>
        <span className="text-muted-foreground text-xs text-pretty">
          {inSearch
            ? "This calendar is in search, so it is there too. Take it out of search first if it should not be."
            : "Anybody can open that page and then sees this calendar's name, price and free times. Without it, only people with its link do."}
        </span>
      </span>
    </label>
  );
}
