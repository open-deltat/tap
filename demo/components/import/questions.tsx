"use client";

import { useState } from "react";
import type { Ask, Choices, Summary } from "@open-deltat/examples/lib/import/understand";
import type { CsvColumns } from "@open-deltat/examples/lib/import/read-csv";
import { FIELD, MainButton, PANEL, QuietButton, Refusal, count } from "./controls";
import { TableColumns } from "./table-columns";
import { ZoneSelect } from "./zone-select";

const LENGTHS = [15, 30, 45, 60, 90, 120, 180] as const;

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
  const [length, setLength] = useState<number | null>(null);
  const [dayFirst, setDayFirst] = useState<boolean | null>(null);
  const [zone, setZone] = useState<string | null>(null);
  const [missing, setMissing] = useState<string | null>(null);

  const answer = () => {
    const open = asks.find((a) => (a.ask === "columns" ? !columns.start : a.ask === "length" ? length === null : a.ask === "day_first" ? dayFirst === null : zone === null));
    if (open) return setMissing(open.ask === "columns" ? "Choose the column that says when a booking starts." : "Answer the question above first.");
    setMissing(null);
    onAnswer({
      ...choices,
      ...(zone !== null && { zone }),
      csv: { ...choices.csv, ...(asks.some((a) => a.ask === "columns") && { columns }), ...(length !== null && { lengthMinutes: length }), ...(dayFirst !== null && { dayFirst }) },
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-balance text-[1.25rem] font-semibold tracking-[-0.01em] text-dt-ink">{asks.length === 1 ? "One question first" : `${count(asks.length, "question")} first`}</h2>
      <section className={PANEL}>
        {asks.map((a, i) => (
          <fieldset key={a.ask} className={i > 0 ? "border-t border-dt-line px-5 py-5 sm:px-6" : "px-5 py-5 sm:px-6"}>
            {a.ask === "columns" ? (
              <>
                <legend className="float-left mb-3 w-full text-[15px] font-medium text-dt-ink">Which column of your table says what?</legend>
                <div className="clear-both">
                  <TableColumns headings={table?.headings ?? []} columns={columns} onChange={setColumns} />
                </div>
              </>
            ) : a.ask === "length" ? (
              <>
                <legend className="float-left mb-3 w-full text-[15px] font-medium text-dt-ink">How long is a booking? Your table only says when it starts.</legend>
                <select aria-label="Length of a booking" value={length ?? ""} onChange={(e) => setLength(Number(e.target.value) || null)} className={`${FIELD} clear-both`}>
                  <option value="">Choose</option>
                  {LENGTHS.map((m) => (
                    <option key={m} value={m}>
                      {m} minutes
                    </option>
                  ))}
                </select>
              </>
            ) : a.ask === "day_first" ? (
              <>
                <legend className="float-left mb-2 w-full text-[15px] font-medium text-dt-ink">Which day is {a.example}?</legend>
                <div className="clear-both flex flex-col">
                  {([[true, a.dayFirst], [false, a.monthFirst]] as const).map(([first, says]) => (
                    <label key={says} className="flex min-h-11 cursor-pointer items-center gap-3 text-[15px] text-dt-ink">
                      <input type="radio" name="day-first" checked={dayFirst === first} onChange={() => setDayFirst(first)} className="size-5 accent-dt-ink" />
                      {says}
                    </label>
                  ))}
                </div>
              </>
            ) : (
              <>
                <legend className="float-left mb-3 w-full text-[15px] font-medium text-dt-ink">Which time zone are the times in?</legend>
                <div className="clear-both">
                  <ZoneSelect label="Time zone" value={zone} onChange={setZone} />
                </div>
              </>
            )}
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
