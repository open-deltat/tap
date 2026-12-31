"use client";

import { cn } from "@/lib/utils";
import type { Who } from "./list-days";

export interface Choice {
  readonly who: Who;
  readonly name: string;
  /** What sets it apart: a room's size, a price of its own. */
  readonly about: string | null;
  /** When it is free next, or that it is not. Null until that is known. */
  readonly next: string | null;
}

/** Who somebody books: one of the people or rooms on a calendar's list, or whoever is free. */
export function WhoPicker({ choices, chosen, disabled, onChoose }: { choices: readonly Choice[]; chosen: Who; disabled: boolean; onChoose: (who: Who) => void }) {
  return (
    <div
      role="group"
      aria-label="Who"
      className={cn(
        "grid gap-2 py-1 sm:grid-cols-[repeat(auto-fit,minmax(10rem,1fr))]",
        // A long list goes on sideways on a phone, so that the month stays in sight under it.
        choices.length > 8
          ? "-mx-4 snap-x scroll-px-4 max-sm:auto-cols-[10rem] max-sm:grid-flow-col max-sm:grid-rows-2 max-sm:overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:px-0"
          : "max-sm:grid-cols-2"
      )}
    >
      {choices.map(({ who, name, about, next }) => (
        <button
          key={who}
          type="button"
          aria-pressed={who === chosen}
          disabled={disabled}
          onClick={() => onChoose(who)}
          className={cn(
            "flex min-h-16 min-w-0 snap-start flex-col justify-center rounded-xl border bg-dt-surface px-3.5 py-2.5 text-left outline-none transition-[border-color,box-shadow] duration-150 focus-visible:ring-[3px] focus-visible:ring-dt-ink/25 motion-reduce:transition-none",
            who === chosen ? "border-dt-ink shadow-[inset_0_0_0_1px_var(--dt-ink)]" : "border-dt-line-strong hover:border-dt-ink-3"
          )}
        >
          <span className="line-clamp-2 text-[15px] leading-snug font-medium text-dt-ink [overflow-wrap:anywhere]">{name}</span>
          <span className="mt-0.5 text-[13px] leading-snug tabular-nums text-dt-ink-2">
            {/* A space as high as a line, so that nothing moves when the times arrive. */}
            {[about, next].filter(Boolean).join(" · ") || "\u00a0"}
          </span>
        </button>
      ))}
    </div>
  );
}
