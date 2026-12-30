"use client";

import Link from "next/link";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Check, Loader2 } from "lucide-react";
import type { ImportView } from "@open-deltat/examples/lib/import/import-service";
import type { Ask, Choices, Summary } from "@open-deltat/examples/lib/import/understand";
import { ExampleMark } from "@/components/example/example-mark";
import { AllInTable } from "./all-in-table";
import { MainButton, PANEL, QuietButton, Refusal, count } from "./controls";
import { exampleFile } from "./example-calendar";
import { OldCalendar } from "./old-calendar";
import { OwnExport } from "./own-export";
import { Questions } from "./questions";
import { SourcePicker } from "./source-picker";
import { Understood } from "./understood";
import { browserZone, send, type OldCalendar as From } from "./send";

type Step =
  /** The link on the dashboard goes straight to the made-up one, so the other ways in don't flash by. */
  | { readonly at: "opening" }
  | { readonly at: "source" }
  | { readonly at: "questions"; readonly from: From; readonly asks: readonly Ask[] }
  | { readonly at: "check"; readonly from: From; readonly summary: Summary }
  | { readonly at: "done"; readonly made: ImportView; readonly bookings: number };

export function ImportWizard({ withExample }: { withExample: boolean }) {
  const [step, setStep] = useState<Step>({ at: withExample ? "opening" : "source" });
  const [choices, setChoices] = useState<Choices>({});
  const [busy, setBusy] = useState<"reading" | "making" | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Two corrections in quick succession: only the answer to the later one counts. */
  const latest = useRef(0);

  const read = async (from: From, wanted: Choices, first: boolean) => {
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
      if (first) {
        setStep({ at: "source" });
        // The reason stands above the link and the file, and a phone may be scrolled past it.
        window.scrollTo({ top: 0 });
      }
      return;
    }
    setStep(answer.value.state === "asks" ? { at: "questions", from, asks: answer.value.asks } : { at: "check", from, summary: answer.value.summary });
    if (first) window.scrollTo({ top: 0 });
  };

  const make = async (from: From, summary: Summary) => {
    setBusy("making");
    setError(null);
    const answer = await send(from, { do: "create", choices, browserZone: browserZone() });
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

  const openExample = useEffectEvent(() => void read({ kind: "example", file: exampleFile(new Date()) }, {}, true));
  useEffect(() => {
    if (!withExample) return;
    // Not at once: in development React mounts twice, and the first one is to ask for nothing.
    const start = setTimeout(openExample);
    return () => clearTimeout(start);
  }, [withExample]);

  switch (step.at) {
    case "opening":
      return <Loader2 aria-label="Opening the example" className="mx-auto mt-16 size-6 animate-spin text-dt-ink-3 motion-reduce:animate-none" />;
    case "source":
      return <SourcePicker busy={busy !== null} error={error} onPick={(from) => void read(from, {}, true)} />;
    case "questions":
      return (
        <Questions
          // One answer can lead to the next question, which starts empty.
          key={JSON.stringify(step.asks)}
          asks={step.asks}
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
          {step.from.kind === "example" ? <ExampleMark className="-mb-3 self-start" /> : null}
          <div aria-busy={busy === "reading"} className={busy === "reading" ? "pointer-events-none opacity-60 transition-opacity delay-150 motion-reduce:transition-none" : undefined}>
            {step.summary.kind === "ours" ? (
              <OwnExport summary={step.summary} />
            ) : (
              <Understood summary={step.summary} choices={choices} onChoose={setChoices} onReread={(wanted) => void read(step.from, wanted, false)} />
            )}
          </div>
          {step.summary.kind === "table" ? (
            <AllInTable
              value={choices.notInTable}
              onChange={(notInTable) => {
                setError(null);
                setChoices({ ...choices, notInTable });
              }}
            />
          ) : null}
          {error ? <Refusal>{error}</Refusal> : null}
          {step.from.kind === "example" ? (
            <MainButton className="self-start" onClick={restart}>
              Bring my own calendar over
            </MainButton>
          ) : (
            <div className="flex flex-col gap-3">
              <p className="text-[14.5px] leading-relaxed text-dt-ink-2">This makes a copy that nobody can book on yet. People keep booking in your old calendar until you switch over.</p>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                <MainButton busy={busy !== null} onClick={() => void make(step.from, step.summary)}>
                  {busy === "making" ? "Copying your bookings" : `Copy ${step.summary.bookings === 0 ? "my calendar" : count(step.summary.bookings, "booking")}`}
                </MainButton>
                <QuietButton disabled={busy === "making"} onClick={restart}>
                  Use another calendar
                </QuietButton>
              </div>
            </div>
          )}
        </div>
      );
    case "done":
      return <Done made={step.made} bookings={step.bookings} onSwitched={(made) => setStep({ ...step, made })} />;
  }
}

function Done({ made, bookings, onSwitched }: { made: ImportView; bookings: number; onSwitched: (made: ImportView) => void }) {
  const only = made.calendars.length === 1 ? made.calendars[0] : undefined;
  return (
    <div className="flex flex-col gap-4">
      <section className={`${PANEL} px-5 py-7 sm:px-6`}>
        <span className="flex size-10 items-center justify-center rounded-full bg-dt-ink text-dt-on-ink">
          <Check className="size-5" />
        </span>
        <h2 className="mt-4 text-balance text-[1.5rem] font-semibold tracking-[-0.02em] text-dt-ink">
          {made.open ? "People can book now" : bookings === 0 ? "Your calendar is here" : `${count(bookings, "booking")} ${bookings === 1 ? "is" : "are"} here`}
        </h2>
        <p className="mt-1.5 text-[15px] leading-relaxed text-dt-ink-2">
          {made.open ? "Every booking that was copied keeps its time." : "Look at them in your dashboard, change what you like, and switch over when you are ready."}
          {made.until ? ` Repeating ones are here until ${made.until.says}.` : null}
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
          className="mt-6 inline-flex min-h-12 max-w-full items-center rounded-full border border-dt-line-strong px-6 text-[15px] font-semibold text-dt-ink transition-[background-color,transform] duration-150 hover:bg-dt-sunken active:scale-[0.97] motion-reduce:transition-none"
        >
          <span className="truncate">{only ? `Go to ${only.name}` : "Go to your calendars"}</span>
        </Link>
      </section>
      {made.open ? null : <OldCalendar from={made} onSwitched={onSwitched} />}
    </div>
  );
}
