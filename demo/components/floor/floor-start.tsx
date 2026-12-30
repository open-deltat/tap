"use client";

import { restaurantPlan, screenPlan } from "@open-deltat/examples/lib/example-plans";
import { checkFloorPlan } from "@open-deltat/examples/lib/floor-plan";
import { toFloorPlanInput, type FloorPlanArg } from "@open-deltat/examples/lib/floor-plan-mcp";
import { EMPTY_DRAFT, draftOf, type Draft } from "./draft";
import { Grid, ItemShape, MarkShape } from "./floor-drawing";

const example = (plan: FloorPlanArg): Draft => {
  const checked = checkFloorPlan(toFloorPlanInput(plan));
  return checked.ok ? draftOf(checked.value) : EMPTY_DRAFT;
};

/** What a calendar without a plan shows: rooms to start from, drawn as they will look. */
export function FloorStart({ mcpUrl, onStart }: { mcpUrl: string | null; onStart: (draft: Draft) => void }) {
  const starts = [
    { name: "Restaurant", draft: example(restaurantPlan()) },
    { name: "Cinema", draft: example(screenPlan()) },
    { name: "Empty room", draft: EMPTY_DRAFT },
  ];
  return (
    <div className="flex flex-col gap-6">
      <h2 className="text-xl font-semibold tracking-tight text-balance text-dt-ink">Let people pick their own table or seat</h2>
      <div className="grid gap-4 sm:grid-cols-3">
        {starts.map(({ name, draft }) => (
          <button
            key={name}
            type="button"
            onClick={() => onStart(draft)}
            className="flex flex-col gap-3 rounded-2xl border border-dt-line bg-dt-surface p-4 text-left outline-none transition-colors hover:border-dt-line-strong hover:bg-dt-sunken focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <svg aria-hidden viewBox={`0 0 ${draft.width} ${draft.height}`} className="pointer-events-none h-44 w-full">
              {draft.things.length === 0 ? <Grid width={draft.width} height={draft.height} /> : null}
              {draft.things.map((t) =>
                t.kind === "mark" ? <MarkShape key={t.key} mark={t} /> : <ItemShape key={t.key} item={t} tone="free" pressLabel={t.name} />
              )}
            </svg>
            <span className="text-[15px] font-medium text-dt-ink">Start with {name === "Empty room" ? "an empty room" : `a ${name.toLowerCase()}`}</span>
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
