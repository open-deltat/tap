import { useEffect, useRef } from "react";
import { Minus, Plus, UserRound } from "lucide-react";
import { MAX_ITEM_PEOPLE } from "@open-deltat/examples/lib/floor-plan";
import { cn } from "@/lib/utils";
import type { Draft, DraftItem } from "./draft";
import { topLeft } from "./seats";

/** Squares over a table that the control needs at the smallest a plan is drawn. */
const ROOM_ABOVE = 4;
/** Its own width, so that at the right wall it still ends inside the drawing. */
const WIDTH = "8.5rem";

/**
 * One person more or less, right at the table. It hangs on the table's top left corner, which stays
 * where it is while the table grows, so the button does not move away under the finger.
 */
export function PeopleStepper({ room, item, onStep }: { room: Draft; item: DraftItem; onStep: (by: 1 | -1) => void }) {
  const pill = useRef<HTMLDivElement>(null);
  // On a phone the drawing is wider than the screen, so for a table at the edge half of this would be out of reach.
  useEffect(() => {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    pill.current?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: still ? "auto" : "smooth" });
  }, []);
  const { x, y } = topLeft(item);
  const above = y >= ROOM_ABOVE;
  // Under a small table as far down as under a large one, for the same reason.
  const at = above ? y : y + Math.max(4, item.height);
  const button = "flex size-11 items-center justify-center rounded-full text-dt-ink outline-none transition-colors hover:bg-dt-sunken focus-visible:ring-[3px] focus-visible:ring-dt-ink/30 disabled:text-dt-ink-3/50 disabled:hover:bg-transparent sm:size-9";
  return (
    <div
      ref={pill}
      role="group"
      aria-label={`People at ${item.name}`}
      style={{ left: `clamp(0px, ${(x / room.width) * 100}%, calc(100% - ${WIDTH}))`, top: `${(at / room.height) * 100}%`, width: WIDTH }}
      className={cn("absolute flex scroll-mx-10 scroll-mt-20 scroll-mb-24 items-center justify-between rounded-full border border-dt-line-strong bg-dt-surface shadow-dt-float", above ? "-translate-y-[calc(100%+0.375rem)]" : "translate-y-1.5")}
    >
      <button type="button" className={button} disabled={item.people <= 1} onClick={() => onStep(-1)} aria-label={`One person less at ${item.name}`}>
        <Minus className="size-4" />
      </button>
      <output aria-live="polite" aria-label={`${item.people} ${item.people === 1 ? "person" : "people"}`} className="flex items-center gap-1 text-sm font-semibold tabular-nums text-dt-ink">
        <UserRound aria-hidden className="size-3.5 text-dt-ink-3" />
        {item.people}
      </output>
      <button type="button" className={button} disabled={item.people >= MAX_ITEM_PEOPLE} onClick={() => onStep(1)} aria-label={`One person more at ${item.name}`}>
        <Plus className="size-4" />
      </button>
    </div>
  );
}
