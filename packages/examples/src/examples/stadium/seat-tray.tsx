"use client";

import { useEffect, useRef } from "react";
import { Eye, Loader2 } from "lucide-react";
import { cn } from "@open-deltat/shared/utils";
import { Button } from "../../components/ui/button";
import { ACCENT_CTA } from "../../lib/accent";
import { seatName } from "./seat-names";
import type { Selection } from "./seat-states";
import { TIERS } from "./structure";
import type { StadiumScene } from "./scene/stadium-scene";

const VIEW = { width: 104, height: 60 };

/** What is picked, what it costs, and the pitch as it looks from there. */
export function SeatTray({
  selection,
  stand,
  scene,
  seated,
  busy,
  onSit,
  onBook,
}: {
  selection: Selection;
  stand: string;
  scene: StadiumScene | null;
  seated: boolean;
  busy: boolean;
  onSit(cell: number): void;
  onBook(): void;
}) {
  const { section, cells } = selection;
  const picked = [...cells];
  const last = picked[picked.length - 1];
  const { name: tier, price } = TIERS[section.ring];
  const seats = section.isBox ? stand : picked.map((cell) => seatName(section, cell)).join(", ");
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (canvas.current && !seated && last !== undefined) scene?.peek(section, last, canvas.current);
  }, [scene, section, last, seated]);

  return (
    <div className="flex items-center gap-3 sm:gap-4">
      {scene && !seated && last !== undefined && (
        <button
          type="button"
          onClick={() => onSit(last)}
          aria-label={`See the pitch from ${section.isBox ? stand : `seat ${seatName(section, last)}`}`}
          className="group relative -my-0.5 -ml-2 shrink-0 overflow-hidden rounded-[14px] bg-dt-sunken outline-offset-2 transition-transform duration-150 active:scale-[0.97]"
        >
          <canvas ref={canvas} width={VIEW.width * 2} height={VIEW.height * 2} style={{ width: VIEW.width, height: VIEW.height }} className="block" />
          <span className="absolute bottom-1 right-1 flex size-6 items-center justify-center rounded-full bg-dt-ink text-dt-on-ink transition-transform duration-150 group-hover:scale-110">
            <Eye className="size-3.5" />
          </span>
        </button>
      )}
      <div className="min-w-0 flex-1">
        <div className="truncate text-[15px] font-semibold tabular-nums text-dt-ink">{seats}</div>
        <div className="truncate text-[12.5px] tabular-nums text-dt-ink-3">
          {section.isBox ? (
            tier
          ) : (
            <>
              <span className="max-sm:hidden">{tier} · </span>
              {stand}
            </>
          )}
        </div>
      </div>
      <Button onClick={onBook} disabled={busy} className={cn("h-12 shrink-0 px-5 text-sm font-semibold tabular-nums sm:h-11 sm:px-6", ACCENT_CTA)}>
        {busy && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
        Book{picked.length > 1 && ` ${picked.length}`} · ${(picked.length * price).toLocaleString("en-US")}
      </Button>
    </div>
  );
}
