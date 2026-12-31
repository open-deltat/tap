import { Plus } from "lucide-react";
import type { StartingPoint } from "@open-deltat/examples/lib/starting-points";
import { DOW_ORDER, minutesOf } from "@open-deltat/examples/builder/schedule";
import { toWeek } from "@open-deltat/examples/lib/weekly-hours";
import { cn } from "@/lib/utils";

// One thing to start from: what somebody will see when they book, small, drawn from the example's own
// settings, and its name. A link on the dashboard, a choice on /new.

/** Sideways on a phone, so that the form below stays in sight. */
export const START_ROW =
  "-mx-4 flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 py-1 [scrollbar-width:none] sm:mx-0 sm:grid sm:overflow-visible sm:px-0";

export const startCardClass = (chosen: boolean): string =>
  cn(
    "flex w-36 shrink-0 snap-start flex-col gap-3 rounded-2xl border bg-dt-surface p-3.5 text-left outline-none transition-[border-color,box-shadow] duration-150 focus-visible:ring-[3px] focus-visible:ring-dt-ink/25 motion-reduce:transition-none sm:w-auto",
    chosen ? "border-dt-ink shadow-[inset_0_0_0_1px_var(--dt-ink)]" : "border-dt-line hover:border-dt-line-strong"
  );

export function StartCard({ point }: { point: StartingPoint }) {
  return (
    <>
      <span aria-hidden className="block h-16 w-full text-dt-accent">
        <Picture point={point} />
      </span>
      <span>
        <span className="block text-sm font-medium text-dt-ink">{point.title}</span>
        <span className="mt-0.5 block text-[12.5px] leading-snug text-pretty text-dt-ink-3">{point.note}</span>
      </span>
    </>
  );
}

/** A room from above, as large as what it stands in. */
export const PlanPicture = ({ plan }: { plan: NonNullable<StartingPoint["plan"]> }) => (
  <svg viewBox={`0 0 ${plan.width} ${plan.height}`} className="size-full">
    {plan.marks.map((m, i) => (
      <rect key={i} x={m.x} y={m.y} width={m.width} height={m.height} rx={0.4} className="fill-dt-line-strong" />
    ))}
    {plan.items.map((i) => (
      <rect key={i.id} x={i.x + 0.1} y={i.y + 0.1} width={i.width - 0.2} height={i.height - 0.2} rx={i.shape === "round" ? i.width / 2 : 0.2} fill="currentColor" />
    ))}
  </svg>
);

function Picture({ point: { id, args, plan } }: { point: StartingPoint }) {
  if (id === "empty") {
    return (
      <span className="flex size-full items-center justify-center rounded-lg border border-dashed border-dt-line-strong text-dt-ink-3">
        <Plus className="size-5" />
      </span>
    );
  }
  if (plan) return <PlanPicture plan={plan} />;
  if (args.people_or_rooms) return <TeamPicture args={args} people={args.people_or_rooms} />;
  const places = args.capacity ?? 1;
  if (places > 1) {
    const across = Math.ceil(Math.sqrt(places * 3));
    return (
      <svg viewBox={`0 0 ${across} ${Math.ceil(places / across)}`} className="size-full">
        {Array.from({ length: places }, (_, i) => (
          <circle key={i} cx={(i % across) + 0.5} cy={Math.floor(i / across) + 0.5} r={0.34} fill="currentColor" />
        ))}
      </svg>
    );
  }
  return (
    <span className="grid size-full grid-cols-2 content-center gap-1">
      {firstTimes(args).map((time) => (
        <span key={time} className="rounded-md bg-dt-accent-soft py-1 text-center text-[11px] font-medium tabular-nums text-dt-accent-ink">
          {time}
        </span>
      ))}
    </span>
  );
}

/** One line for each on the list, and the days they are there. */
function TeamPicture({ args, people }: { args: StartingPoint["args"]; people: NonNullable<StartingPoint["args"]["people_or_rooms"]> }) {
  const weeks = people.map((p) => toWeek(p.weekly_hours ?? args.weekly_hours ?? {}));
  const days = DOW_ORDER.filter((dow) => weeks.some((week) => week[dow]?.length));
  return (
    <svg viewBox={`0 0 ${days.length + 1.4} ${weeks.length}`} className="size-full">
      {weeks.map((week, row) => (
        <g key={row}>
          <circle cx={0.5} cy={row + 0.5} r={0.32} fill="currentColor" />
          {days.map((dow, i) => (
            <rect key={dow} x={i + 1.4} y={row + 0.24} width={0.86} height={0.52} rx={0.14} className={week[dow]?.length ? "fill-current" : "fill-dt-taken"} />
          ))}
        </g>
      ))}
    </svg>
  );
}

const pad = (n: number) => String(n).padStart(2, "0");

function firstTimes({ weekly_hours, slot_minutes = 30 }: StartingPoint["args"]): string[] {
  const week = toWeek(weekly_hours ?? {});
  const [opens] = DOW_ORDER.flatMap((dow) => week[dow] ?? []);
  const from = opens ? minutesOf(opens.start) : null;
  if (from === null) return [];
  return Array.from({ length: 4 }, (_, i) => from + i * slot_minutes).map((m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`);
}
