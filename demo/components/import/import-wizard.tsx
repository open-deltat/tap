"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { Check } from "lucide-react";
import type { ImportView } from "@open-deltat/examples/lib/import/import-service";
import type { Ask, Choices, Summary } from "@open-deltat/examples/lib/import/understand";
import { MainButton, PANEL, QuietButton, Refusal, count } from "./controls";
import { Questions } from "./questions";
import { SourcePicker } from "./source-picker";
import { StartChoice, type StartPick } from "./start-choice";
import { Understood } from "./understood";
import { browserZone, send, type OldCalendar } from "./send";
import { sayDay } from "./say-day";

type Step =
  | { readonly at: "source" }
  | { readonly at: "questions"; readonly from: OldCalendar; readonly asks: readonly Ask[]; readonly table: Summary["table"] }
  | { readonly at: "check"; readonly from: OldCalendar; readonly summary: Summary }
  | { readonly at: "done"; readonly made: ImportView; readonly bookings: number };

export function ImportWizard() {
  const [step, setStep] = useState<Step>({ at: "source" });
  const [choices, setChoices] = useState<Choices>({});
  const [pick, setPick] = useState<StartPick>({ when: "later" });
  const [busy, setBusy] = useState<"reading" | "making" | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Two corrections in quick succession: only the answer to the later one counts. */
  const latest = useRef(0);

  const read = async (from: OldCalendar, wanted: Choices, first: boolean) => {
    const turn = (latest.current += 1);
    const before = choices;
    setBusy("reading");
    setError(null);
    setChoices(wanted);
    const answer = await send(from, { do: "preview", choices: wanted, browserZone: browserZone() });
    if (turn !== latest.current) return;
    setBusy(null);
    if (!answer.ok) {
      // What is on screen still belongs to the choices from before.
      setChoices(before);
      setError(answer.error);
      return;
    }
    if (first) setPick(from.kind === "link" ? { when: "on", day: null } : { when: "later" });
    setStep(answer.value.state === "asks" ? { at: "questions", from, asks: answer.value.asks, table: answer.value.table } : { at: "check", from, summary: answer.value.summary });
    if (first) window.scrollTo({ top: 0 });
  };

  const make = async (from: OldCalendar, summary: Summary) => {
    if (pick.when === "on" && pick.day === null) return setError("Pick the day your old calendar stops and this one opens.");
    setBusy("making");
    setError(null);
    const answer = await send(from, { do: "create", choices, browserZone: browserZone(), start: pick.when === "on" ? { when: "on", day: pick.day } : pick });
    setBusy(null);
    if (!answer.ok) return setError(answer.error);
    setStep({ at: "done", made: answer.value, bookings: summary.bookings });
    window.scrollTo({ top: 0 });
  };

  const restart = () => {
    latest.current += 1;
    setBusy(null);
    setError(null);
    setChoices({});
    setStep({ at: "source" });
  };

  switch (step.at) {
    case "source":
      return <SourcePicker busy={busy !== null} error={error} onPick={(from) => void read(from, {}, true)} />;
    case "questions":
      return (
        <Questions
          asks={step.asks}
          table={step.table}
          choices={choices}
          busy={busy !== null}
          error={error}
          onAnswer={(answered) => void read(step.from, answered, false)}
          onOther={restart}
        />
      );
    case "check":
      return (
        <div className="flex flex-col gap-6">
          <div aria-busy={busy === "reading"} className={busy === "reading" ? "pointer-events-none opacity-60 transition-opacity delay-150 motion-reduce:transition-none" : undefined}>
            <Understood summary={step.summary} choices={choices} onChoose={setChoices} onReread={(wanted) => void read(step.from, wanted, false)} />
          </div>
          <StartChoice from={step.from.kind} pick={pick} onPick={setPick} />
          {error ? <Refusal>{error}</Refusal> : null}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <MainButton busy={busy !== null} onClick={() => void make(step.from, step.summary)}>
              {busy === "making" ? "Copying your bookings" : `Bring over ${step.summary.bookings === 0 ? "my calendar" : count(step.summary.bookings, "booking")}`}
            </MainButton>
            <QuietButton disabled={busy === "making"} onClick={restart}>
              Use another calendar
            </QuietButton>
          </div>
        </div>
      );
    case "done":
      return <Done made={step.made} bookings={step.bookings} />;
  }
}

function Done({ made, bookings }: { made: ImportView; bookings: number }) {
  const only = made.calendars.length === 1 ? made.calendars[0] : undefined;
  return (
    <section className={`${PANEL} px-5 py-7 sm:px-6`}>
      <span className="flex size-10 items-center justify-center rounded-full bg-dt-ink text-dt-on-ink">
        <Check className="size-5" />
      </span>
      <h2 className="mt-4 text-balance text-[1.5rem] font-semibold tracking-[-0.02em] text-dt-ink">
        {bookings === 0 ? "Your calendar is here" : `${count(bookings, "booking")} ${bookings === 1 ? "is" : "are"} here`}
      </h2>
      <p className="mt-1.5 text-[15px] leading-relaxed text-dt-ink-2">
        {made.state.is === "open"
          ? "People can book now, and nobody can take a time that is already sold."
          : made.state.until !== null
            ? `People can book here from ${sayDay(made.state.until)}. Stop your old calendar the evening before.`
            : "Nobody can book here yet. Open it once your old calendar has stopped."}
      </p>
      <ul className="mt-4 flex flex-wrap gap-2">
        {made.calendars.map((c) => (
          <li key={c.id} className="max-w-full truncate rounded-full bg-dt-sunken px-3 py-1.5 text-[13.5px] text-dt-ink">
            {c.name}
          </li>
        ))}
      </ul>
      <Link
        href={only ? `/dashboard/c/${only.id}` : "/dashboard"}
        className="mt-6 inline-flex min-h-12 max-w-full items-center rounded-full bg-dt-ink px-6 text-[15px] font-semibold text-dt-on-ink transition-[background-color,transform] duration-150 hover:bg-dt-ink/85 active:scale-[0.97] motion-reduce:transition-none"
      >
        <span className="truncate">{only ? `Go to ${only.name}` : "Go to your calendars"}</span>
      </Link>
    </section>
  );
}
