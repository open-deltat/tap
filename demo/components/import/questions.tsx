"use client";

import { useState, type ReactNode } from "react";
import type { Ask, Choices } from "@open-deltat/examples/lib/import/understand";
import { Choice, DayField, MainButton, PANEL, QuietButton, Refusal, count } from "./controls";
import { FreeDays } from "./free-days";
import { ZoneSelect } from "./zone-select";

const listOf = new Intl.ListFormat("en", { type: "conjunction" });

const MOST_NAMED = 8;

const Question = ({ children }: { children: ReactNode }) => <legend className="float-left mb-3 w-full text-[15px] font-medium text-dt-ink [overflow-wrap:anywhere]">{children}</legend>;

/** What the old calendar leaves open and nobody but its owner knows. */
export function Questions({
  asks,
  choices,
  busy,
  error,
  onAnswer,
  onOther,
}: {
  asks: readonly Ask[];
  choices: Choices;
  busy: boolean;
  error: string | null;
  onAnswer: (choices: Choices) => void;
  onOther: () => void;
}) {
  const [until, setUntil] = useState<string | null>(null);
  const [zone, setZone] = useState<string | null>(null);
  const [zones, setZones] = useState<Readonly<Record<string, string>>>({});
  const [together, setTogether] = useState<NonNullable<Choices["together"]>>({});
  const [freeDays, setFreeDays] = useState<NonNullable<Choices["freeDays"]>>(choices.freeDays ?? {});
  const [splitBy, setSplitBy] = useState<Choices["splitBy"]>(undefined);
  const [missing, setMissing] = useState(false);

  const isAnswered = (a: Ask): boolean => {
    switch (a.ask) {
      case "until":
        return true;
      case "zone":
        return zone !== null;
      case "split":
        return splitBy !== undefined;
      case "zones":
        return a.names.every((name) => zones[name] !== undefined);
      case "free_days":
        return a.days.every((d) => freeDays[d.id] !== undefined);
      case "rooms":
      case "other_rooms":
        return a.cells.every(({ cell }) => together[cell] !== undefined);
    }
  };

  const answer = () => {
    if (!asks.every(isAnswered)) return setMissing(true);
    setMissing(false);
    const tooMany = asks.find((a) => a.ask === "until");
    onAnswer({
      ...choices,
      ...(zone !== null && { zone }),
      ...(splitBy !== undefined && { splitBy }),
      ...(tooMany && { until: until ?? tooMany.latest.date }),
      zones: { ...choices.zones, ...zones },
      together: { ...choices.together, ...together },
      freeDays,
    });
  };

  const body = (a: Ask): ReactNode => {
    switch (a.ask) {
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
      case "split":
        return (
          <>
            <Question>Can these be booked at the same time?</Question>
            <div className="clear-both flex flex-col gap-1">
              {a.ways.map(({ by, names }) => (
                <Choice key={by} name="split" checked={splitBy === by} onPick={() => setSplitBy(by)}>
                  Yes, each by itself: {listOf.format(names.length > MOST_NAMED ? [...names.slice(0, MOST_NAMED), `${names.length - MOST_NAMED} more`] : names)}
                </Choice>
              ))}
              <Choice name="split" checked={splitBy === null} onPick={() => setSplitBy(null)}>
                No, it is all the time of one person or one thing, so a booking in one takes the others too
              </Choice>
            </div>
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
      case "free_days":
        return (
          <>
            <Question>{a.days.length === 1 ? "Are you closed on these days?" : "On which of these days are you closed?"}</Question>
            <div className="clear-both flex flex-col gap-2">
              <p className="text-[14.5px] leading-relaxed text-dt-ink-2">
                Your old calendar marks them as free, so people can book on them unless you keep them closed. Google does that with every whole day you don’t change yourself, also with holidays.
              </p>
              <FreeDays days={a.days} answers={freeDays} onAnswer={setFreeDays} />
            </div>
          </>
        );
      case "rooms":
      case "other_rooms": {
        const isOther = a.ask === "other_rooms";
        const [one, many] = a.by === "staff" ? ["person", "people"] : isOther ? ["calendar", "calendars"] : ["room", "rooms"];
        const pick = (cell: string, means: "one" | "any" | readonly string[]) => setTogether({ ...together, [cell]: means === "one" || means === "any" ? means : [...means] });
        const isPicked = (cell: string, offer: readonly string[]) => Array.isArray(together[cell]) && together[cell].join("\n") === offer.join("\n");
        const suggested = a.cells.filter((c) => c.offers.length > 0);
        return (
          <>
            <Question>
              {isOther ? "Some bookings also say this. Do they take other calendars too?" : `Which ${many} are meant? A booking for several takes every one of them.`}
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
                  {isOther ? null : (
                    <Choice name={`rooms ${cell}`} checked={together[cell] === "one"} onPick={() => pick(cell, "one")}>
                      One {one} called that
                    </Choice>
                  )}
                  <Choice name={`rooms ${cell}`} checked={together[cell] === "any"} onPick={() => pick(cell, "any")}>
                    {isOther ? "No, only the one it is in" : `No ${one} in particular, so put it where it is free`}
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
      {missing || error ? <Refusal>{missing ? "Answer everything above first." : error}</Refusal> : null}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <MainButton busy={busy} onClick={answer}>
          Show what you understood
        </MainButton>
        <QuietButton onClick={onOther}>Use another calendar</QuietButton>
      </div>
    </div>
  );
}
