import type { Line } from "@open-deltat/examples/lib/import/understand";
import { Choice, QuietButton } from "./controls";
import { Rest, SHOWN } from "./lines";

/** Entries that each need an answer of their own, with one press for all of them where there are several. */
export function AnswerEach<L extends Line & { readonly id: string }, C extends string>({
  name,
  lines,
  ways,
  answerOf,
  onAnswer,
}: {
  /** For the radio buttons, so that two lists on one page don't mix. */
  name: string;
  lines: readonly L[];
  ways: readonly { readonly choice: C; readonly one: string; readonly all: string }[];
  answerOf: (line: L) => C | undefined;
  onAnswer: (answers: Readonly<Record<string, C>>) => void;
}) {
  return (
    <div>
      {lines.length > 1 ? (
        <div className="flex flex-wrap gap-x-6">
          {ways.map(({ choice, all }) => (
            <QuietButton key={choice} onClick={() => onAnswer(Object.fromEntries(lines.map((l) => [l.id, choice])))} className="text-dt-ink underline">
              {all}
            </QuietButton>
          ))}
        </div>
      ) : null}
      <ul className="flex max-h-[32rem] flex-col divide-y divide-dt-line overflow-y-auto">
        {lines.slice(0, SHOWN).map((l) => (
          <li key={l.id} className="grid gap-x-6 py-2.5 sm:grid-cols-[1fr_auto] sm:items-center">
            <EntryLine line={l} />
            <div role="radiogroup" aria-label={`${l.what}, ${l.when}`} className="flex flex-wrap gap-x-6">
              {ways.map(({ choice, one }) => (
                <Choice key={choice} name={`${name} ${l.id}`} checked={answerOf(l) === choice} onPick={() => onAnswer({ [l.id]: choice })}>
                  {one}
                </Choice>
              ))}
            </div>
          </li>
        ))}
      </ul>
      <Rest lines={lines} />
    </div>
  );
}

export function EntryLine({ line: { what, when, in: place, note } }: { line: Line }) {
  return (
    <div className="min-w-0 text-[14.5px] leading-snug text-dt-ink [overflow-wrap:anywhere]">
      <span className="font-medium">{what}</span>
      {place === null ? null : `, ${place}`}
      <span className="block tabular-nums text-dt-ink-2">
        {when}
        {note === null ? null : ` (${note})`}
      </span>
    </div>
  );
}
