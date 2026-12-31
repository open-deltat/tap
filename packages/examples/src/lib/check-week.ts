import { DAY_NAMES, minutesOf, weekProblem, type WeekHours } from "../examples/builder/schedule";
import { validateWeek, type Outcome } from "./bookable-service";

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

/**
 * The checks a person would make reading the hours back: every block readable and forwards, no two
 * blocks on a day overlapping, and at least one block long enough for one slot. Counts and the
 * empty week are left to validateWeek, the gate the dashboard shares.
 */
function checkHours(week: WeekHours, slotMinutes: number): Outcome<null> {
  const problem = weekProblem(week);
  if (problem !== null) return fail(problem);

  const parsed = DAY_NAMES.map((label, dow) => ({
    label,
    blocks: (week[dow] ?? []).flatMap((b) => {
      const from = minutesOf(b.start);
      const to = minutesOf(b.end);
      return from === null || to === null ? [] : [{ text: `${b.start}-${b.end}`, from, to }];
    }),
  }));

  for (const day of parsed) {
    const sorted = [...day.blocks].sort((a, b) => a.from - b.from);
    const clash = sorted.findIndex((b, i) => i > 0 && b.from < (sorted[i - 1]?.to ?? 0));
    const first = sorted[clash - 1];
    const second = sorted[clash];
    if (clash > 0 && first && second) return fail(`Two blocks overlap on ${day.label}: ${first.text} and ${second.text}.`);
  }

  const lengths = parsed.flatMap((d) => d.blocks.map((b) => b.to - b.from));
  if (lengths.length > 0 && Math.max(...lengths) < slotMinutes) {
    return fail(`No block is long enough for a ${slotMinutes}-minute slot. Open for longer, or make one booking shorter.`);
  }
  return { ok: true, value: null };
}

export function checkWeek(week: WeekHours, slotMinutes: number): Outcome<null> {
  const readable = checkHours(week, slotMinutes);
  if (!readable.ok) return readable;
  const gated = validateWeek(week);
  return gated.ok ? { ok: true, value: null } : gated;
}

/** The same for the own hours of everybody on a list, naming whose are wrong. */
export function checkOwnWeeks(items: readonly { readonly name: string; readonly week: WeekHours | null }[], slotMinutes: number): Outcome<null> {
  for (const { name, week } of items) {
    const checked = week && checkWeek(week, slotMinutes);
    if (checked && !checked.ok) return fail(`${name}: ${checked.error}`);
  }
  return { ok: true, value: null };
}
