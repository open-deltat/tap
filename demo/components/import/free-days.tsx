import type { Choices } from "@open-deltat/examples/lib/import/understand";
import type { FreeLine } from "@open-deltat/examples/lib/import/unsure";
import { Choice, QuietButton } from "./controls";

type Answers = NonNullable<Choices["freeDays"]>;

const WAYS = [
  { choice: "close", one: "Keep closed", all: "Keep all closed" },
  { choice: "open", one: "Leave open", all: "Leave all open" },
] as const;

/** Whole days marked as free in the old calendar. A holiday and a birthday look the same there, so nothing is picked before the owner does. */
export function FreeDays({ days, answers, onAnswer }: { days: readonly FreeLine[]; answers: Answers; onAnswer: (answers: Answers) => void }) {
  return (
    <div>
      {days.length > 1 ? (
        <div className="flex flex-wrap gap-x-6">
          {WAYS.map(({ choice, all }) => (
            <QuietButton key={choice} onClick={() => onAnswer({ ...answers, ...Object.fromEntries(days.map((d) => [d.id, choice])) })} className="text-dt-ink underline">
              {all}
            </QuietButton>
          ))}
        </div>
      ) : null}
      <ul className="flex flex-col divide-y divide-dt-line">
        {days.map((d) => (
          <li key={d.id} className="grid gap-x-6 py-2.5 sm:grid-cols-[1fr_auto] sm:items-center">
            <div className="min-w-0 text-[14.5px] leading-snug text-dt-ink [overflow-wrap:anywhere]">
              <span className="font-medium">{d.what}</span>
              {d.in === null ? null : `, ${d.in}`}
              <span className="block tabular-nums text-dt-ink-2">
                {d.when}
                {d.note === null ? null : ` (${d.note})`}
              </span>
            </div>
            <div role="radiogroup" aria-label={`${d.what}, ${d.when}`} className="flex gap-x-6">
              {WAYS.map(({ choice, one }) => (
                <Choice key={choice} name={`free ${d.id}`} checked={answers[d.id] === choice} onPick={() => onAnswer({ ...answers, [d.id]: choice })}>
                  {one}
                </Choice>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
