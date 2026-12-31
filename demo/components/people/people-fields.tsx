"use client";

import { useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { ChevronDown, Plus, X } from "lucide-react";
import { WeekHoursEditor } from "@open-deltat/examples/components/week-hours-editor";
import { MAX_LISTED } from "@open-deltat/examples/lib/people-list";
import type { WeekHours } from "@open-deltat/examples/builder/schedule";
import { cn } from "@/lib/utils";
import { newPerson, type PersonDraft } from "./people-draft";
import { WeekLines } from "./week-lines";

const RING = "outline-none focus-visible:ring-[3px] focus-visible:ring-dt-ink/20";
const CONTROL = cn("h-11 min-w-0 rounded-xl border border-dt-line-strong bg-dt-surface px-3 text-base text-dt-ink transition-colors focus-visible:border-dt-ink sm:h-10 sm:text-sm", RING);

/** Who can be booked on a calendar: a name each, and behind it their hours, price and size. */
export function PeopleFields({
  people,
  week,
  currency,
  onChange,
  linkOf,
}: {
  people: readonly PersonDraft[];
  /** The calendar's hours, for whoever has none of their own. */
  week: WeekHours;
  currency: string;
  onChange: (people: readonly PersonDraft[]) => void;
  /** The booking link of one who is on the calendar already. */
  linkOf?: (person: PersonDraft) => ReactNode;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const set = (key: string, changed: Partial<PersonDraft>) => onChange(people.map((p) => (p.key === key ? { ...p, ...changed } : p)));
  const add = () => {
    const person = newPerson();
    // At once and not a frame later, or the first letters of a quick typist go nowhere.
    flushSync(() => onChange([...people, person]));
    document.getElementById(`person-${person.key}`)?.focus();
  };
  return (
    <div className="flex flex-col">
      <ul className="flex flex-col gap-3">
        {people.map((p) => {
          const isOpen = open === p.key;
          const takeOff = people.length > 1 ? () => onChange(people.filter((other) => other.key !== p.key)) : null;
          return (
            <li key={p.key} className="rounded-2xl border border-dt-line-strong bg-dt-surface px-4 pt-4 pb-2">
              <div className="flex items-center gap-1">
                <input
                  id={`person-${p.key}`}
                  aria-label="Name"
                  value={p.name}
                  placeholder="Anna, Lift 2, Room A"
                  maxLength={40}
                  autoComplete="off"
                  onChange={(e) => set(p.key, { name: e.target.value })}
                  className={cn(CONTROL, "flex-1 font-medium")}
                />
                {/* A line added by mistake goes at once. Whoever has a name is taken off further in. */}
                {takeOff && p.name.trim() === "" ? (
                  <button
                    type="button"
                    aria-label="Remove this empty line"
                    onClick={takeOff}
                    className={cn("-mr-2 flex size-11 shrink-0 items-center justify-center rounded-full text-dt-ink-3 transition-colors hover:bg-dt-sunken hover:text-dt-ink sm:size-10", RING)}
                  >
                    <X className="size-4" />
                  </button>
                ) : null}
              </div>
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => setOpen(isOpen ? null : p.key)}
                className={cn("mt-1 flex min-h-11 w-full items-center justify-between gap-3 rounded-lg py-1.5 text-left text-sm text-dt-ink-2 hover:text-dt-ink sm:min-h-9", RING)}
              >
                <span>{p.week ? <WeekLines week={p.week} /> : "Same hours as the calendar"}</span>
                <ChevronDown className={cn("size-4 shrink-0 text-dt-ink-3 transition-transform duration-150 motion-reduce:transition-none", isOpen && "rotate-180")} />
              </button>
              {isOpen ? (
                <div className="flex flex-col gap-4 pt-2 pb-1">
                  <div role="radiogroup" aria-label={`Hours of ${p.name || "this one"}`} className="grid grid-cols-2 gap-1 rounded-xl bg-dt-sunken p-1">
                    {(["shared", "own"] as const).map((kind) => (
                      <label
                        key={kind}
                        className={cn(
                          "flex min-h-10 cursor-pointer items-center justify-center rounded-lg px-2 text-center text-sm font-medium transition-colors has-focus-visible:ring-[3px] has-focus-visible:ring-dt-ink/20",
                          (p.week !== null) === (kind === "own") ? "bg-dt-surface text-dt-ink shadow-xs" : "text-dt-ink-2 hover:text-dt-ink"
                        )}
                      >
                        <input
                          type="radio"
                          name={`hours-${p.key}`}
                          checked={(p.week !== null) === (kind === "own")}
                          onChange={() => set(p.key, { week: kind === "own" ? week : null })}
                          className="sr-only"
                        />
                        {kind === "own" ? "Own hours" : "Calendar's hours"}
                      </label>
                    ))}
                  </div>
                  {p.week ? <WeekHoursEditor week={p.week} onChange={(own) => set(p.key, { week: own })} /> : null}
                  <label className="flex items-center justify-between gap-4 text-sm text-dt-ink-2">
                    Price
                    <span className="flex items-center gap-2">
                      <input inputMode="decimal" value={p.price} placeholder="Same" maxLength={9} onChange={(e) => set(p.key, { price: e.target.value })} className={cn(CONTROL, "w-24 text-right tabular-nums")} />
                      {currency}
                    </span>
                  </label>
                  <label className="flex items-center justify-between gap-4 text-sm text-dt-ink-2">
                    Most guests at once
                    <input inputMode="numeric" value={p.people} maxLength={4} onChange={(e) => set(p.key, { people: e.target.value })} className={cn(CONTROL, "w-24 text-right tabular-nums")} />
                  </label>
                  {linkOf?.(p)}
                  {takeOff ? (
                    <button type="button" onClick={takeOff} className={cn("flex min-h-11 w-fit items-center rounded-lg text-left text-sm font-medium text-dt-ink-2 underline underline-offset-4 hover:text-dt-ink sm:min-h-9", RING)}>
                      Take {p.name.trim() || "this one"} off the list
                    </button>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {people.length < MAX_LISTED ? (
        <button type="button" onClick={add} className={cn("mt-1 flex min-h-11 w-fit items-center gap-1.5 rounded-lg pr-2 text-sm font-medium text-dt-ink", RING)}>
          <Plus className="size-4" /> Add a person or room
        </button>
      ) : null}
    </div>
  );
}
