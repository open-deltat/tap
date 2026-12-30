"use client";

import { useState, type ReactNode } from "react";
import { cn } from "@open-deltat/shared/utils";
import { WeekHoursEditor } from "@open-deltat/examples/components/week-hours-editor";
import { DOW_LABEL, DOW_ORDER, type WeekHours } from "@open-deltat/examples/builder/schedule";
import type { Choices, Summary } from "@open-deltat/examples/lib/import/understand";
import type { LabelKind } from "@open-deltat/examples/lib/import/source";
import { SLOT_OPTIONS } from "@/components/dashboard/availability-editor";
import { FIELD, PANEL, QuietButton, Row, count } from "./controls";
import { TableColumns } from "./table-columns";
import { ZoneSelect } from "./zone-select";

// What we understood, with every guess where it can be put right. A choice that changes what the old
// calendar means is worked out again on the server (`onReread`); one that only names something is kept here.

const SPLIT: Readonly<Record<LabelKind, string>> = {
  room: "One for each room, court or table",
  calendar: "One for each calendar in the file",
  staff: "One for each person it is with",
  place: "One for each place",
};
const WHOLE = "One calendar for everything";

const sayWeek = (week: WeekHours): string => {
  const days = DOW_ORDER.map((d) => ({ day: DOW_LABEL[d], hours: (week[d] ?? []).map((r) => `${r.start} to ${r.end}`).join(", ") })).filter((d) => d.hours !== "");
  const runs = days.reduce<{ first: string; last: string; hours: string }[]>((all, d) => {
    const run = all.at(-1);
    return run?.hours === d.hours ? [...all.slice(0, -1), { ...run, last: d.day }] : [...all, { first: d.day, last: d.day, hours: d.hours }];
  }, []);
  return runs.length === 0 ? "Closed every day" : runs.map((r) => `${r.first === r.last ? r.first : `${r.first} to ${r.last}`}, ${r.hours}`).join("; ");
};

export function Understood({
  summary: s,
  choices,
  onChoose,
  onReread,
}: {
  summary: Summary;
  choices: Choices;
  onChoose: (choices: Choices) => void;
  onReread: (choices: Choices) => void;
}) {
  const [hoursOpen, setHoursOpen] = useState(false);
  const week = choices.week ?? s.week;
  const slot = choices.slotMinutes ?? s.slotMinutes;
  const several = s.parts.length > 1;
  const asTables = s.as === "tables";
  const notes = worthKnowing(s, () => onReread({ ...choices, wholeDays: s.wholeDaysClose ? "leave out" : "close" }));

  return (
    <div className="flex flex-col gap-6">
      <section className={PANEL}>
        <div className="px-5 pt-6 pb-5 sm:px-6">
          <h2 className="text-[1.75rem] font-semibold tracking-[-0.02em] tabular-nums text-dt-ink">{s.bookings === 0 ? "No bookings ahead" : `${count(s.bookings, "booking")} ahead`}</h2>
          {s.first && s.last ? (
            <p className="mt-1 text-[14.5px] text-dt-ink-2">
              From {s.first} to {s.last}
            </p>
          ) : null}
          {several ? (
            <ul className="mt-4 flex max-h-56 flex-wrap gap-2 overflow-y-auto">
              {s.parts.map((p) => (
                <li key={p.name} className="max-w-full truncate rounded-full bg-dt-sunken px-3 py-1.5 text-[13.5px] text-dt-ink">
                  {p.name} <span className="tabular-nums text-dt-ink-3">{p.bookings}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        {several && !asTables ? null : (
          <Row label="Name" from="People see it on your booking page.">
            <input aria-label="Name" maxLength={60} value={choices.name ?? s.name} onChange={(e) => onChoose({ ...choices, name: e.target.value })} className={FIELD} />
          </Row>
        )}

        <Row
          label="Opening hours"
          from={choices.week ? null : s.hours === "bookings" ? "Guessed from when your bookings are. Your old calendar doesn’t say." : "There are too few bookings to guess from, so these are only a start."}
        >
          <div className="flex flex-wrap items-start justify-between gap-x-4">
            <p className="py-3 text-[14.5px] text-dt-ink sm:max-w-[24rem]">{sayWeek(week)}</p>
            <QuietButton aria-expanded={hoursOpen} onClick={() => setHoursOpen(!hoursOpen)}>
              {hoursOpen ? "Hide the days" : "Change"}
            </QuietButton>
          </div>
          {hoursOpen ? <WeekHoursEditor week={week} onChange={(w) => onChoose({ ...choices, week: w })} /> : null}
        </Row>

        <Row label="A new booking lasts">
          <select aria-label="A new booking lasts" value={slot} onChange={(e) => onChoose({ ...choices, slotMinutes: Number(e.target.value) })} className={FIELD}>
            {SLOT_OPTIONS.map((m) => (
              <option key={m} value={m}>
                {m} minutes
              </option>
            ))}
          </select>
        </Row>

        {s.ways.length > 0 ? (
          <Row label="How many calendars">
            <div className="flex flex-col gap-2">
              <select
                aria-label="How many calendars"
                value={s.by ?? ""}
                onChange={(e) => onReread({ ...choices, splitBy: s.ways.find((w) => w.by === e.target.value)?.by ?? null, as: undefined, capacity: undefined })}
                className={FIELD}
              >
                {s.ways.map((w) => (
                  <option key={w.by} value={w.by}>
                    {SPLIT[w.by]} ({w.parts})
                  </option>
                ))}
                <option value="">{WHOLE}</option>
              </select>
              {s.by === null ? null : (
                <select aria-label="How people pick one" value={s.as} onChange={(e) => onReread({ ...choices, as: e.target.value === "tables" ? "tables" : "calendars" })} className={FIELD}>
                  <option value="calendars">Each with a booking page of its own</option>
                  <option value="tables">One booking page with a plan to pick from</option>
                </select>
              )}
            </div>
          </Row>
        ) : null}

        <Row label="At the same time" from={s.most > 1 ? `In your old calendar up to ${s.most} overlap${several ? " in one" : ""}.` : null}>
          <CapacityField key={s.capacity} value={s.capacity} each={several} onChange={(capacity) => onReread({ ...choices, capacity })} />
        </Row>

        <Row label="Time zone" from={s.zoneFrom === "this browser" ? "Your old calendar doesn’t name one, so this is the one of this device." : null}>
          <ZoneSelect label="Time zone" value={s.zone} onChange={(zone) => onReread({ ...choices, zone })} />
        </Row>

        {s.table ? (
          <details className="border-t border-dt-line">
            <summary className="flex min-h-12 cursor-pointer items-center px-5 text-[14px] font-medium text-dt-ink-2 hover:text-dt-ink sm:px-6">Which column says what</summary>
            <div className="px-5 pb-5 sm:px-6">
              <TableColumns headings={s.table.headings} columns={s.table.columns} onChange={(columns) => onReread({ ...choices, csv: { ...choices.csv, columns } })} />
            </div>
          </details>
        ) : null}
      </section>

      {notes.length > 0 ? (
        <section className="rounded-3xl border border-dt-held/40 bg-dt-held-soft px-5 py-5 text-dt-held-ink sm:px-6">
          <h3 className="text-[15px] font-semibold">Look at this before you go on</h3>
          <ul className="mt-2 flex flex-col gap-3 text-[14.5px] leading-relaxed">
            {notes.map((n) => (
              <li key={n.key}>{n.says}</li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

/** Sent when the owner leaves the field, so that typing 12 doesn't ask about 1 first. */
function CapacityField({ value, each, onChange }: { value: number; each: boolean; onChange: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  return (
    <label className="flex items-center gap-3 text-[14.5px] text-dt-ink-2">
      <input
        type="number"
        min={1}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          const n = Number(text);
          if (Number.isInteger(n) && n >= 1) {
            if (n !== value) onChange(n);
          } else setText(String(value));
        }}
        className={cn(FIELD, "w-24 tabular-nums")}
      />
      {each ? "bookings fit in each" : "bookings fit"}
    </label>
  );
}

const SHOWN = 5;

function Listed({ items }: { items: readonly string[] }) {
  return (
    <ul className="mt-1 list-disc pl-5">
      {items.slice(0, SHOWN).map((i, n) => (
        <li key={n} className="[overflow-wrap:anywhere]">
          {i}
        </li>
      ))}
      {items.length > SHOWN ? <li>and {items.length - SHOWN} more</li> : null}
    </ul>
  );
}

function worthKnowing(s: Summary, toggleWholeDays: () => void): { key: string; says: ReactNode }[] {
  return [
    s.doubled.length > 0 && {
      key: "doubled",
      says: (
        <>
          {count(s.doubled.length, "booking")} {s.doubled.length === 1 ? "is" : "are"} at a time already taken by another. All that time stays taken here, and you see both names.
          <Listed items={s.doubled.map((d) => [d.when, d.title, s.parts.length > 1 ? d.part : null].filter((x) => x !== null).join(", "))} />
        </>
      ),
    },
    s.wholeDays > 0 && {
      key: "whole-days",
      says: (
        <>
          {count(s.wholeDays, "entry", "entries")} over whole days{" "}
          {s.wholeDaysClose ? "will close those days, as for a holiday." : "will be left out, so people can book those days."}
          <button type="button" onClick={toggleWholeDays} className="flex min-h-11 items-center font-semibold underline underline-offset-4">
            {s.wholeDaysClose ? "Keep those days open" : "Close those days"}
          </button>
        </>
      ),
    },
    s.withoutPart > 0 && { key: "without", says: `${count(s.withoutPart, "booking")} ${s.withoutPart === 1 ? "doesn’t" : "don’t"} say where. Each gets one that is free then.` },
    s.unconfirmed > 0 && { key: "unconfirmed", says: `${count(s.unconfirmed, "booking")} not confirmed yet. ${s.unconfirmed === 1 ? "It keeps its" : "They keep their"} time.` },
    s.unreadable.length > 0 && {
      key: "unreadable",
      says: (
        <>
          {count(s.unreadable.length, "entry", "entries")} could not be read and will be missing. Add {s.unreadable.length === 1 ? "it" : "them"} by hand.
          <Listed items={s.unreadable} />
        </>
      ),
    },
    s.leftOut.cancelled + s.leftOut.free + s.leftOut.noLength > 0 && {
      key: "left-out",
      says: `Left out: ${[
        s.leftOut.cancelled > 0 && `${s.leftOut.cancelled} cancelled`,
        s.leftOut.free > 0 && `${s.leftOut.free} marked as free time`,
        s.leftOut.noLength > 0 && `${s.leftOut.noLength} without a length (if that is a booking, add it by hand)`,
      ]
        .filter((x) => x !== false)
        .join(", ")}.`,
    },
  ].filter((n) => n !== false);
}
