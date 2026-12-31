"use client";

import { useState } from "react";
import type { Draft } from "./draft";
import { Grid, ItemShape, MarkShape } from "./floor-drawing";
import { startsFor } from "./starts";

/** What a calendar without a plan shows: rooms to start from, drawn as they will look. */
export function FloorStart({ places, booked, mcpUrl, onStart }: { places: number; booked: number; mcpUrl: string | null; onStart: (draft: Draft) => void }) {
  const [starts] = useState(() => startsFor(places));
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h2 className="text-xl font-semibold tracking-tight text-balance text-dt-ink">Let people pick their own place</h2>
        <p className="max-w-prose text-sm text-pretty text-dt-ink-2">
          A table, a seat, a desk, a room, a parking spot: each thing you draw is booked by itself.
          {places > 1 ? ` That replaces the ${places} bookings this calendar takes at the same time now.` : ""}
        </p>
        <BookedBefore count={booked} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {starts.map(({ label, draft }) => (
          <button
            key={label}
            type="button"
            onClick={() => onStart(draft)}
            className="flex flex-col gap-3 rounded-2xl border border-dt-line bg-dt-surface p-4 text-left outline-none transition-colors hover:border-dt-line-strong hover:bg-dt-sunken focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <svg aria-hidden viewBox={`0 0 ${draft.width} ${draft.height}`} className="pointer-events-none h-32 w-full sm:h-44">
              {draft.things.length === 0 ? <Grid width={draft.width} height={draft.height} /> : null}
              {draft.things.map((t) =>
                t.kind === "mark" ? <MarkShape key={t.key} mark={t} /> : <ItemShape key={t.key} item={t} tone="free" pressLabel={t.name} />
              )}
            </svg>
            <span className="text-[15px] font-medium text-dt-ink">{label}</span>
          </button>
        ))}
      </div>
      {mcpUrl ? (
        <p className="max-w-prose text-sm text-dt-ink-2">
          Or let your AI assistant draw it. Add <code className="rounded bg-dt-sunken px-1.5 py-0.5 text-[13px] [overflow-wrap:anywhere]">{mcpUrl}</code> as a connector and describe the
          room, or give it a photo.
        </p>
      ) : null}
    </div>
  );
}

/** What becomes of the bookings a calendar already has once it gets a plan. */
export function BookedBefore({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <p className="max-w-prose rounded-lg bg-dt-held-soft px-3 py-2 text-sm text-pretty text-dt-held-ink">
      {count === 1 ? "1 booking is still to come. It stays, and nothing on the plan can be booked at its time." : `${count} bookings are still to come. They stay, and nothing on the plan can be booked at their times.`}
    </p>
  );
}
