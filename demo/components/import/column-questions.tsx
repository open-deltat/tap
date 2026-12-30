import type { Ask, Choices } from "@open-deltat/examples/lib/import/understand";
import type { OtherColumn, OtherUse, RepeatAnswer } from "@open-deltat/examples/lib/import/read-csv";
import { Choice, FIELD, QuietButton, count } from "./controls";

// What a table's own columns leave open. Each of these can change when a time is taken, or how often.

type Csv = NonNullable<Choices["csv"]>;
type AskOf<K extends Ask["ask"]> = Extract<Ask, { ask: K }>;

const USES: Readonly<Record<OtherUse, string>> = {
  end: "It is when the booking ends",
  duration: "It is how long the booking is",
  repeats: "It is how often the booking happens",
  status: "It is whether the booking takes place",
};
const REPEATS: readonly (readonly [RepeatAnswer, string])[] = [
  ["once", "Only once, on its date"],
  ["daily", "Every day"],
  ["weekly", "Every week"],
  ["every two weeks", "Every two weeks"],
  ["monthly on that date", "Every month, on the same date"],
  ["monthly on that weekday", "Every month, on the same weekday"],
  ["leave out", "Something else: don’t copy these, list them for me"],
];

const NAME = "text-[14.5px] font-medium text-dt-ink [overflow-wrap:anywhere]";
const BESIDE = "text-[14px] text-dt-ink-2 [overflow-wrap:anywhere]";

export function UnusedColumns({ ask, others = {}, onChange }: { ask: AskOf<"unused">; others: Csv["others"]; onChange: (others: Record<string, OtherColumn>) => void }) {
  const plain = ask.columns.filter((c) => c.looksLike === null);
  const odd = ask.columns.filter((c) => c.looksLike !== null);
  return (
    <div className="clear-both flex flex-col gap-5">
      {odd.map(({ heading, example, uses }) => (
        <fieldset key={heading}>
          <legend className={NAME}>{heading}</legend>
          <p className={BESIDE}>
            It says “{example}”. Does that change when a booking is?
          </p>
          <Choice name={`other ${heading}`} checked={others[heading] === "ignore"} onPick={() => onChange({ ...others, [heading]: "ignore" })}>
            No, go without this column
          </Choice>
          {uses.map((use) => (
            <Choice key={use} name={`other ${heading}`} checked={others[heading] === use} onPick={() => onChange({ ...others, [heading]: use })}>
              {USES[use]}
            </Choice>
          ))}
          <Choice name={`other ${heading}`} checked={others[heading] === "leave out"} onPick={() => onChange({ ...others, [heading]: "leave out" })}>
            Yes: don’t copy such rows, list them for me
          </Choice>
        </fieldset>
      ))}
      {plain.length > 0 ? (
        <div>
          <ul className="flex flex-col gap-1.5">
            {plain.map(({ heading, example }) => (
              <li key={heading}>
                <span className={NAME}>{heading}</span> <span className={BESIDE}>for example “{example}”</span>
              </li>
            ))}
          </ul>
          <label className="mt-2 flex min-h-11 cursor-pointer items-center gap-3 text-[15px] text-dt-ink">
            <input
              type="checkbox"
              checked={plain.every((c) => others[c.heading] === "ignore")}
              onChange={(e) => {
                const kept = Object.fromEntries(Object.entries(others).filter(([h]) => !plain.some((c) => c.heading === h)));
                onChange(e.target.checked ? { ...kept, ...Object.fromEntries(plain.map((c) => [c.heading, "ignore" as const])) } : kept);
              }}
              className="size-5 shrink-0 accent-dt-ink"
            />
            Fine, go without {plain.length === 1 ? "this column" : `these ${plain.length} columns`}
          </label>
        </div>
      ) : null}
    </div>
  );
}

export function StatusWords({ ask, words = {}, onChange }: { ask: AskOf<"words">; words: Csv["words"]; onChange: (words: Record<string, "taken" | "gone">) => void }) {
  const all = (means: "taken" | "gone") => onChange(Object.fromEntries(ask.words.map(({ word }) => [word, means])));
  return (
    <div className="clear-both flex flex-col gap-4">
      {ask.words.length > 2 ? (
        <div className="flex flex-wrap gap-x-5">
          <QuietButton onClick={() => all("taken")}>All take their time</QuietButton>
          <QuietButton onClick={() => all("gone")}>None of them does</QuietButton>
        </div>
      ) : null}
      {ask.words.map(({ word, heading, example, count: n }) => (
        <fieldset key={word}>
          <legend className={NAME}>“{word}”</legend>
          <p className={BESIDE}>
            {count(n, "booking")} under “{heading}”, for example {example}
          </p>
          <Choice name={`word ${word}`} checked={words[word] === "taken"} onPick={() => onChange({ ...words, [word]: "taken" })}>
            Its time is taken
          </Choice>
          <Choice name={`word ${word}`} checked={words[word] === "gone"} onPick={() => onChange({ ...words, [word]: "gone" })}>
            Its time is free, leave it out
          </Choice>
        </fieldset>
      ))}
    </div>
  );
}

export function RepeatTexts({ ask, repeats = {}, onChange }: { ask: AskOf<"repeats">; repeats: Csv["repeats"]; onChange: (repeats: Record<string, RepeatAnswer>) => void }) {
  return (
    <div className="clear-both flex flex-col gap-4">
      {ask.texts.map(({ text, guess, example, count: n, ends }) => (
        <label key={text} className="grid gap-1.5">
          <span className={NAME}>“{text}”</span>
          <span className={BESIDE}>
            {count(n, "booking")}, for example {example}. {ends === null ? "It names no last day we can read, so it would go on as far ahead as you choose on the next page." : `The first one ends: ${ends}.`}
          </span>
          <select value={repeats[text] ?? ""} onChange={(e) => onChange(Object.fromEntries([...Object.entries(repeats).filter(([t]) => t !== text), ...REPEATS.filter(([r]) => r === e.target.value).map(([r]) => [text, r] as const)]))} className={FIELD}>
            <option value="">Choose</option>
            {REPEATS.map(([value, says]) => (
              <option key={value} value={value}>
                {says}
                {value === guess ? " (it sounds like this)" : ""}
              </option>
            ))}
          </select>
        </label>
      ))}
    </div>
  );
}

export function EndDate({ ask, value, onChange }: { ask: AskOf<"end_date">; value: Csv["endDate"]; onChange: (value: NonNullable<Csv["endDate"]>) => void }) {
  const answers = [
    ["weekly", "Every week until then"],
    ["every two weeks", "Every two weeks until then"],
    ["daily", "Every day until then, at the same time"],
    ["through", "One long booking, day and night, until then"],
    ["leave out", "Something else: don’t copy these, list them for me"],
  ] as const;
  return (
    <div className="clear-both flex flex-col">
      <p className={`${BESIDE} mb-1`}>
        For example {ask.example}, from {ask.from} to {ask.to}.
      </p>
      {answers.map(([answer, says]) => (
        <Choice key={answer} name="end-date" checked={value === answer} onPick={() => onChange(answer)}>
          {says}
        </Choice>
      ))}
    </div>
  );
}
