"use client";

import { useState, type ReactNode } from "react";
import type { Ask, Choices, Summary } from "@open-deltat/examples/lib/import/understand";
import type { CsvColumns } from "@open-deltat/examples/lib/import/read-csv";
import { EndDate, RepeatTexts, StatusWords, UnusedColumns } from "./column-questions";
import { Choice, DayField, FIELD, MainButton, PANEL, QuietButton, Refusal, count } from "./controls";
import { TableColumns } from "./table-columns";
import { ZoneSelect } from "./zone-select";

const LENGTHS = [15, 30, 45, 60, 90, 120, 180] as const;
const listOf = new Intl.ListFormat("en", { type: "conjunction" });

const Question = ({ children }: { children: ReactNode }) => <legend className="float-left mb-3 w-full text-[15px] font-medium text-dt-ink [overflow-wrap:anywhere]">{children}</legend>;

/** What the old calendar leaves open and nobody but its owner knows. */
export function Questions({
  asks,
  table,
  choices,
  busy,
  error,
  onAnswer,
  onOther,
}: {
  asks: readonly Ask[];
  table: Summary["table"];
  choices: Choices;
  busy: boolean;
  error: string | null;
  onAnswer: (choices: Choices) => void;
  onOther: () => void;
}) {
  const [columns, setColumns] = useState<CsvColumns>(table?.columns ?? {});
  const [csv, setCsv] = useState<Omit<NonNullable<Choices["csv"]>, "columns">>({});
  const [until, setUntil] = useState<string | null>(null);
  const [zone, setZone] = useState<string | null>(null);
  const [zones, setZones] = useState<Readonly<Record<string, string>>>({});
  const [together, setTogether] = useState<NonNullable<Choices["together"]>>({});
  const [missing, setMissing] = useState<string | null>(null);

  const isAnswered = (a: Ask): boolean => {
    switch (a.ask) {
      case "columns":
        return columns.start !== undefined;
      case "start_column":
        return csv.startColumn !== undefined;
      case "length":
        // Or a column that nobody used says it.
        return csv.lengthMinutes !== undefined || Object.values(csv.others ?? {}).some((use) => use === "end" || use === "duration");
      case "unused":
        return a.columns.every(({ heading }) => csv.others?.[heading] !== undefined);
      case "words":
        return a.words.every(({ word }) => csv.words?.[word] !== undefined);
      case "repeats":
        return a.texts.every(({ text }) => csv.repeats?.[text] !== undefined);
      case "end_date":
        return csv.endDate !== undefined;
      case "until":
        return true;
      case "length_unit":
        return csv.lengthUnit !== undefined;
      case "day_first":
        return csv.dayFirst !== undefined;
      case "zone":
        return zone !== null;
      case "zones":
        return a.names.every((name) => zones[name] !== undefined);
      case "rooms":
        return a.cells.every(({ cell }) => together[cell] !== undefined);
    }
  };

  const answer = () => {
    const open = asks.find((a) => !isAnswered(a));
    if (open) return setMissing(open.ask === "columns" ? "Choose the column that says when a booking starts." : "Answer everything above first.");
    setMissing(null);
    const tooMany = asks.find((a) => a.ask === "until");
    onAnswer({
      ...choices,
      ...(zone !== null && { zone }),
      ...(tooMany && { until: until ?? tooMany.latest.date }),
      zones: { ...choices.zones, ...zones },
      together: { ...choices.together, ...together },
      csv: {
        ...choices.csv,
        ...csv,
        others: { ...choices.csv?.others, ...csv.others },
        words: { ...choices.csv?.words, ...csv.words },
        repeats: { ...choices.csv?.repeats, ...csv.repeats },
        ...(asks.some((a) => a.ask === "columns") && { columns }),
      },
    });
  };

  const body = (a: Ask): ReactNode => {
    switch (a.ask) {
      case "columns":
        return (
          <>
            <Question>Which column of your table says what?</Question>
            <div className="clear-both">
              <TableColumns headings={table?.headings ?? []} columns={columns} onChange={setColumns} />
            </div>
          </>
        );
      case "start_column":
        return (
          <>
            <Question>Several columns hold a date. Which one is the day of the booking?</Question>
            <div className="clear-both flex flex-col">
              {a.options.map(({ heading, example }) => (
                <Choice key={heading} name="start-column" checked={csv.startColumn === heading} onPick={() => setCsv({ ...csv, startColumn: heading })}>
                  {heading} <span className="text-dt-ink-3">for example {example}</span>
                </Choice>
              ))}
            </div>
          </>
        );
      case "length":
        return (
          <>
            <Question>How long is a booking? Your table only says when it starts.</Question>
            <select aria-label="Length of a booking" value={csv.lengthMinutes ?? ""} onChange={(e) => setCsv({ ...csv, lengthMinutes: Number(e.target.value) || undefined })} className={`${FIELD} clear-both`}>
              <option value="">Choose</option>
              {LENGTHS.map((m) => (
                <option key={m} value={m}>
                  {m} minutes
                </option>
              ))}
            </select>
          </>
        );
      case "length_unit":
        return (
          <>
            <Question>
              Your column “{a.heading}” says “{a.example}”. What does that count?
            </Question>
            <div className="clear-both flex flex-col">
              {(["minutes", "hours"] as const).map((unit) => (
                <Choice key={unit} name="length-unit" checked={csv.lengthUnit === unit} onPick={() => setCsv({ ...csv, lengthUnit: unit })}>
                  {unit === "minutes" ? "Minutes" : "Hours"}
                </Choice>
              ))}
            </div>
          </>
        );
      case "day_first":
        return (
          <>
            <Question>Which day is {a.example}?</Question>
            <div className="clear-both flex flex-col">
              {([[true, a.dayFirst], [false, a.monthFirst]] as const).map(([first, says]) => (
                <Choice key={says} name="day-first" checked={csv.dayFirst === first} onPick={() => setCsv({ ...csv, dayFirst: first })}>
                  {says}
                </Choice>
              ))}
            </div>
          </>
        );
      case "zone":
        return (
          <>
            <Question>Which time zone are the times in?</Question>
            <div className="clear-both">
              <ZoneSelect label="Time zone" value={zone} onChange={setZone} />
            </div>
          </>
        );
      case "zones":
        return (
          <>
            <Question>Your calendar uses names of time zones that could be several places. Which place does each mean?</Question>
            <div className="clear-both flex flex-col gap-3">
              {a.names.map((name) => (
                <label key={name} className="grid gap-1 text-[14.5px] text-dt-ink sm:grid-cols-[1fr_1.2fr] sm:items-center sm:gap-5">
                  <span className="[overflow-wrap:anywhere]">{name}</span>
                  <ZoneSelect label={name} value={zones[name] ?? null} onChange={(z) => setZones({ ...zones, [name]: z })} />
                </label>
              ))}
            </div>
          </>
        );
      case "unused":
        return (
          <>
            <Question>{a.columns.length === 1 ? "We don’t use one column of your table" : `We don’t use ${a.columns.length} columns of your table`}</Question>
            <UnusedColumns ask={a} others={csv.others} onChange={(others) => setCsv({ ...csv, others })} />
          </>
        );
      case "words":
        return (
          <>
            <Question>Does a booking with {a.words.length === 1 ? "this word" : "these words"} still take its time?</Question>
            <StatusWords ask={a} words={csv.words} onChange={(words) => setCsv({ ...csv, words })} />
          </>
        );
      case "repeats":
        return (
          <>
            <Question>Some bookings seem to happen more than once. What does each of these mean?</Question>
            <RepeatTexts ask={a} repeats={csv.repeats} onChange={(repeats) => setCsv({ ...csv, repeats })} />
          </>
        );
      case "end_date":
        return (
          <>
            <Question>
              {count(a.count, "booking")} {a.count === 1 ? "has" : "have"} a last day under “{a.heading}” long after the first. What happens in between?
            </Question>
            <EndDate ask={a} value={csv.endDate} onChange={(endDate) => setCsv({ ...csv, endDate })} />
          </>
        );
      case "until":
        return (
          <>
            <Question>Until when do we copy your repeating bookings?</Question>
            <div className="clear-both flex flex-col gap-2">
              <p className="text-[14.5px] leading-relaxed text-dt-ink-2">
                For a whole year that is {count(a.bookings, "booking")}, and one account can bring over {a.most.toLocaleString("en")}. {a.latest.says} is the last day that fits. An earlier one is fine too, such as the end of your term.
              </p>
              <DayField label="Copy repeating bookings until" value={until ?? a.latest.date} latest={a.latest.date} onChange={setUntil} />
            </div>
          </>
        );
      case "rooms": {
        const [one, many] = a.by === "staff" ? ["person", "people"] : ["room", "rooms"];
        const pick = (cell: string, means: "one" | "any" | readonly string[]) => setTogether({ ...together, [cell]: means === "one" || means === "any" ? means : [...means] });
        const isPicked = (cell: string, offer: readonly string[]) => Array.isArray(together[cell]) && together[cell].join("\n") === offer.join("\n");
        const suggested = a.cells.filter((c) => c.offers.length > 0);
        return (
          <>
            <Question>
              Which {many} are meant? A booking for several takes every one of them.
            </Question>
            <div className="clear-both flex flex-col gap-4">
              {suggested.length > 2 ? (
                <div>
                  <QuietButton onClick={() => setTogether({ ...together, ...Object.fromEntries(suggested.map(({ cell, offers: [first = []] }) => [cell, [...first]])) })}>Pick the first answer for all</QuietButton>
                </div>
              ) : null}
              {a.cells.map(({ cell, offers }) => (
                <fieldset key={cell}>
                  <legend className="text-[14.5px] font-medium text-dt-ink [overflow-wrap:anywhere]">“{cell}”</legend>
                  {offers.map((offer) => (
                    <Choice key={offer.join("\n")} name={`rooms ${cell}`} checked={isPicked(cell, offer)} onPick={() => pick(cell, offer)}>
                      {listOf.format(offer)}
                    </Choice>
                  ))}
                  <Choice name={`rooms ${cell}`} checked={together[cell] === "one"} onPick={() => pick(cell, "one")}>
                    One {one} called that
                  </Choice>
                  <Choice name={`rooms ${cell}`} checked={together[cell] === "any"} onPick={() => pick(cell, "any")}>
                    No {one} in particular, so put it where it is free
                  </Choice>
                </fieldset>
              ))}
            </div>
          </>
        );
      }
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-balance text-[1.25rem] font-semibold tracking-[-0.01em] text-dt-ink">{asks.length === 1 ? "One question first" : `${count(asks.length, "question")} first`}</h2>
      <section className={PANEL}>
        {asks.map((a, i) => (
          <fieldset key={a.ask} className={i > 0 ? "border-t border-dt-line px-5 py-5 sm:px-6" : "px-5 py-5 sm:px-6"}>
            {body(a)}
          </fieldset>
        ))}
      </section>
      {(missing ?? error) ? <Refusal>{missing ?? error}</Refusal> : null}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <MainButton busy={busy} onClick={answer}>
          Show what you understood
        </MainButton>
        <QuietButton onClick={onOther}>Use another calendar</QuietButton>
      </div>
    </div>
  );
}
