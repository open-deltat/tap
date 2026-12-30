import type { ReactNode } from "react";
import type { ImportAsk } from "@open-deltat/examples/lib/import/import-request";
import type { Difference } from "@open-deltat/examples/lib/import/import-service";
import type { OldRows } from "@open-deltat/examples/lib/import/source";
import type { Listed } from "@open-deltat/examples/lib/import/understand";
import { notCopied, sayOldRows } from "@open-deltat/examples/lib/import/unsure";
import { AnswerEach } from "./answer-each";
import { CLOSE_HERE, DayField, QuietButton, count } from "./controls";
import { FirstWeeks } from "./first-weeks";
import { FreeDays } from "./free-days";
import { Lines } from "./lines";
import { PickRoom } from "./pick-room";
import { UnsureEntries } from "./unsure-entries";

const listOf = new Intl.ListFormat("en", { type: "conjunction" });

/** What the owner decides about the differences. */
export type Decided = Pick<Extract<ImportAsk, { do: "look" }>, "gone" | "goneEach" | "roomFor" | "rooms" | "freeDays" | "until">;

const GONE = [
  { choice: "keep", one: "Keep it taken", all: "Keep all taken" },
  { choice: "remove", one: "Free it", all: "Free all" },
] as const;

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="border-t border-dt-line pt-4 text-dt-ink">
      <h3 className="text-[15px] font-semibold">{title}</h3>
      {children}
    </div>
  );
}

const SAYS = "mt-0.5 text-[14px] leading-relaxed text-dt-ink-2";
const PICK = "flex min-h-11 cursor-pointer items-center gap-3 text-[14.5px] text-dt-ink";

/** An assistant read that table and counted its rows. Whether that is all of them, only its owner can tell. */
function OldTable({ rows }: { rows: OldRows }) {
  return (
    <p className="text-[14.5px] leading-relaxed text-dt-ink">
      <span className="tabular-nums">{sayOldRows(rows)}</span> Your assistant counted them. If your table has more or fewer than {rows.total.toLocaleString("en")}, ask it to read the table again.
    </p>
  );
}

/** Left out as the old calendar says, so it is folded away. */
function Folded({ list, says }: { list: Listed; says: string }) {
  return (
    <details className="border-t border-dt-line pt-2 text-[14.5px] text-dt-ink">
      <summary className="flex min-h-11 cursor-pointer items-center underline underline-offset-4">{says}</summary>
      <Lines list={list} />
    </details>
  );
}

// What the old calendar says now against what was copied, by name and time. Nothing opens before its
// owner has seen this, so all of it is here and nothing is only a number.
export function Differences({ d, decided, busy, onDecide }: { d: Difference; decided: Decided; busy: boolean; onDecide: (decided: Decided) => void }) {
  const newFree = d.free.filter((f) => f.isNew && !f.wholeDay);
  const newFreeDays = d.free.filter((f) => f.isNew && f.wholeDay);
  const freeDaysBefore = d.free.filter((f) => !f.isNew && f.wholeDay).map((f) => ({ ...f, note: f.choice === "close" ? "stays closed" : "can be booked" }));
  const freeBefore = d.free.filter((f) => !f.isNew && !f.wholeDay);
  const isSame = d.from !== "copy" && d.added.count + d.moved.count + d.changed.count + d.gone.count + d.rooms.length + newFree.length + newFreeDays.length + notCopied(d.unsure.lines) === 0;
  const nameOf = new Map(d.places.map((p) => [p.id, p.name]));
  const pick = (room: string, ids: string[]) => onDecide({ ...decided, rooms: { ...decided.rooms, [room]: ids } });
  return (
    <div className="flex flex-col gap-4">
      <p className="text-[15px] text-dt-ink">
        {isSame ? "Nothing changed there. " : null}
        <span className="tabular-nums">{count(d.unchanged, "booking")}</span> {d.unchanged === 1 ? "is" : "are"} as copied.
      </p>
      {d.oldRows ? <OldTable rows={d.oldRows} /> : null}

      {d.rooms.map((room) => {
        const goesTo = decided.rooms[room.name];
        return (
          <Part key={room.name} title={`“${room.name}” is not here yet`}>
            <p className={SAYS}>
              {count(room.bookings.count, "booking")} there. If it only has a new name, tick what it is called here
              {d.roomsGone.length > 0 ? ` (your old calendar no longer has ${d.roomsGone.map((r) => `“${r}”`).join(", ")})` : null}. If it is really new, take this import back and bring your calendar over again.
            </p>
            <Lines list={room.bookings} />
            {room.maybe ? (
              <QuietButton disabled={busy} onClick={() => pick(room.name, [...(room.maybe ?? [])])} className="text-dt-ink underline">
                It means {listOf.format(room.maybe.map((id) => nameOf.get(id) ?? ""))}
              </QuietButton>
            ) : null}
            <fieldset disabled={busy} className="mt-2 max-h-64 overflow-y-auto">
              <legend className="sr-only">What is “{room.name}” here?</legend>
              {d.places.map((place) => (
                <label key={place.id} className={PICK}>
                  <input
                    type="checkbox"
                    checked={goesTo?.includes(place.id) ?? false}
                    onChange={(e) => pick(room.name, e.target.checked ? [...(goesTo ?? []), place.id] : (goesTo ?? []).filter((id) => id !== place.id))}
                    className="size-5 accent-dt-ink"
                  />
                  <span className="min-w-0 truncate">{place.name}</span>
                </label>
              ))}
              <label className={PICK}>
                <input type="checkbox" checked={goesTo?.length === 0} onChange={() => pick(room.name, [])} className="size-5 accent-dt-ink" />
                Leave these bookings out
              </label>
            </fieldset>
          </Part>
        );
      })}

      {newFreeDays.length > 0 ? (
        <Part title={`${count(newFreeDays.length, "entry", "entries")} over whole days, marked as free, that ${newFreeDays.length === 1 ? "is" : "are"} new or changed`}>
          <p className={SAYS}>People can book on these days unless you keep them closed. Many calendars mark every whole day as free, also holidays.</p>
          <fieldset disabled={busy}>
            <FreeDays days={newFreeDays} answers={decided.freeDays} onAnswer={(freeDays) => onDecide({ ...decided, freeDays })} />
          </fieldset>
        </Part>
      ) : null}
      {newFree.length > 0 ? (
        <Part title={`${count(newFree.length, "entry", "entries")} marked as free, new or changed`}>
          <p className={SAYS}>
            {newFree.length === 1 ? "Its time" : "Their times"} can be booked here. If one is taken, {CLOSE_HERE}
          </p>
          <Lines list={{ count: newFree.length, lines: newFree }} />
        </Part>
      ) : null}
      {freeDaysBefore.length > 0 ? (
        <Part title="Whole days marked as free, as you decided at the copy">
          <Lines list={{ count: freeDaysBefore.length, lines: freeDaysBefore }} />
        </Part>
      ) : null}
      {freeBefore.length > 0 ? (
        <Folded list={{ count: freeBefore.length, lines: freeBefore }} says={`${count(freeBefore.length, "other entry", "other entries")} marked as free, so ${freeBefore.length === 1 ? "its time" : "their times"} can be booked here`} />
      ) : null}
      {d.cancelled.count > 0 ? <Folded list={d.cancelled} says={`${d.cancelled.count.toLocaleString("en")} cancelled there, so left out`} /> : null}
      {d.over.count > 0 ? <Folded list={d.over} says={`${d.over.count.toLocaleString("en")} over already, so left out`} /> : null}
      {d.notUsed.length > 0 ? (
        <Folded
          list={{ count: d.notUsed.length, lines: d.notUsed.map((n) => ({ when: null, what: n.what, in: null, note: n.example === null ? null : `for example “${n.example}”` })) }}
          says="What else is in the file and is not copied"
        />
      ) : null}
      {d.unsure.count > 0 ? (
        <Part title="What we are not sure about">
          <div className="mt-2 text-[14.5px] leading-relaxed">
            <UnsureEntries list={d.unsure} />
          </div>
        </Part>
      ) : null}
      {d.clashes.count > 0 ? (
        <Part title={`${count(d.clashes.count, "booking")} at a time somebody booked here`}>
          <p className={SAYS}>Both are sold, so talk to one of the two people.</p>
          <Lines list={d.clashes} />
        </Part>
      ) : null}
      {d.overlaps.count > 0 ? (
        <Part title={`${count(d.overlaps.count, "booking")} at a time another one has`}>
          <p className={SAYS}>All of that time stays taken, and you see both names.</p>
          <Lines list={d.overlaps} />
        </Part>
      ) : null}
      {d.added.count > 0 ? (
        <Part title={`${d.added.count.toLocaleString("en")} new`}>
          <Lines list={d.added} />
        </Part>
      ) : null}
      {d.moved.count > 0 ? (
        <Part title={`${d.moved.count.toLocaleString("en")} moved`}>
          <Lines list={d.moved} />
        </Part>
      ) : null}
      {d.changed.count > 0 ? (
        <Part title={`${d.changed.count.toLocaleString("en")} with another name or note`}>
          <p className={SAYS}>{d.changed.count === 1 ? "Its time is" : "Their times are"} the same as before. What you see here is updated.</p>
          <Lines list={d.changed} />
        </Part>
      ) : null}
      {d.gone.count > 0 ? (
        <Part title={`${d.gone.count.toLocaleString("en")} no longer there`}>
          <p className={SAYS}>{d.gone.count === 1 ? "If it was cancelled or moved, free its time" : "Free the time of each that was cancelled or moved"}. Until you do, nobody can book it here.</p>
          <fieldset disabled={busy}>
            <AnswerEach name="gone" lines={d.gone.lines} ways={GONE} answerOf={(l) => decided.goneEach[l.id] ?? decided.gone} onAnswer={(more) => onDecide({ ...decided, goneEach: { ...decided.goneEach, ...more } })} />
          </fieldset>
        </Part>
      ) : null}
      {d.roomless.count > 0 ? (
        <Part title={`${count(d.roomless.count, "entry", "entries")} of your old calendar ${d.roomless.count === 1 ? "doesn’t" : "don’t"} say where`}>
          <p className={SAYS}>
            We put {d.roomless.count === 1 ? "it" : "each"} where it was free, and only there is the time taken. {d.from === "copy" ? "If one belongs elsewhere, leave this as it is, add your old calendar once more as a file, and pick its place." : "If you know better, pick the right place."}
          </p>
          {d.from === "copy" ? (
            <Lines list={d.roomless} />
          ) : (
            <fieldset disabled={busy}>
              <PickRoom
                lines={d.roomless.lines.map((l) => ({ ...l, goesTo: decided.roomFor[l.id] ?? l.goesTo }))}
                rooms={d.places}
                onPick={(id, room) => onDecide({ ...decided, roomFor: { ...decided.roomFor, [id]: room } })}
              />
            </fieldset>
          )}
        </Part>
      ) : null}
      {d.until ? (
        <Part title={`Repeating bookings are here until ${d.until.says}`}>
          <p className={SAYS}>After that day their times can be booked. {d.from === "copy" ? null : "Pick a later one if you need more, up to a year ahead."}</p>
          {d.from === "copy" ? null : (
            <div className="mt-2">
              <DayField key={d.until.date} label="Copy repeating bookings until" value={decided.until ?? d.until.date} earliest={d.until.date} onChange={(until) => onDecide({ ...decided, until })} />
            </div>
          )}
        </Part>
      ) : null}
      {d.firstWeeks.from === null ? null : (
        <Part title={d.opens ? "What will be taken here when it opens" : "What will be taken here"}>
          <FirstWeeks weeks={d.firstWeeks} />
        </Part>
      )}
    </div>
  );
}
