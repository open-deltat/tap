"use client";

import { Check, Copy } from "lucide-react";
import { useCopy } from "@/lib/use-copy";

/** The link to send to guests, from the list. `name` tells the buttons apart for whoever hears them. */
export function CopyLink({ url, name }: { url: string; name: string }) {
  const { state, copy } = useCopy();
  return (
    <button
      type="button"
      aria-label={`Copy the booking link of ${name}`}
      onClick={() => void copy(url)}
      className="inline-flex min-h-11 items-center gap-1.5 text-[13.5px] font-medium text-dt-ink-2 transition-colors hover:text-dt-ink sm:min-h-9"
    >
      {state === "copied" ? <Check className="size-3.5 text-dt-accent" /> : <Copy className="size-3.5" />}
      <span aria-live="polite" className="sm:min-w-16 sm:text-left">
        {state === "copied" ? "Copied" : state === "failed" ? "Not copied" : "Copy link"}
      </span>
    </button>
  );
}
