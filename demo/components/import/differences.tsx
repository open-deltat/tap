import type { ReactNode } from "react";
import type { ImportAsk } from "@open-deltat/examples/lib/import/import-request";
import type { Difference } from "@open-deltat/examples/lib/import/import-service";
import { count } from "./controls";
import { Lines } from "./lines";

/** What the owner decides about the differences. */
export type Decided = Pick<Extract<ImportAsk, { do: "look" }>, "gone" | "rooms">;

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

// What the old calendar says now against what was copied, by name and time. Nothing opens before its
// owner has seen this, so all of it is here and nothing is only a number.
export function Differences({ d, decided, busy, onDecide }: { d: Difference; decided: Decided; busy: boolean; onDecide: (decided: Decided) => void }) {
  const isSame = d.added.count + d.moved.count + d.gone.count + d.rooms.length === 0;
  const pick = (room: string, ids: string[]) => onDecide({ ...decided, rooms: { ...decided.rooms, [room]: ids } });
  return (
    <div className="flex flex-col gap-4">
      <p className="text-[15px] text-dt-ink">
        {isSame ? "Nothing changed there. " : null}
        <span className="tabular-nums">{count(d.unchanged, "booking")}</span> {d.unchanged === 1 ? "is" : "are"} as copied.
      </p>

      {d.rooms.map((room) => {
        const goesTo = decided.rooms[room.name];
        return (
          <Part key={room.name} title={`“${room.name}” is not here yet`}>
            <p className={SAYS}>
              {count(room.bookings.count, "booking")} there. If it only has a new name, tick what it is called here
              {d.roomsGone.length > 0 ? ` (your old calendar no longer has ${d.roomsGone.map((r) => `“${r}”`).join(", ")})` : null}. If it is really new, take this import back and bring your calendar over again.
            </p>
            <Lines list={room.bookings} />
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

      {d.unsure.count > 0 ? (
        <Part title={`${count(d.unsure.count, "entry", "entries")} we are not sure about`}>
          <p className={SAYS}>Where it says “Not copied”, the time can be booked here. If it is taken, book it here yourself after opening, or correct it in your old calendar first.</p>
          <Lines list={d.unsure} />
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
      {d.gone.count > 0 ? (
        <Part title={`${d.gone.count.toLocaleString("en")} no longer there`}>
          <Lines list={d.gone} />
          <fieldset disabled={busy} className="mt-2">
            <legend className="sr-only">What happens to them here?</legend>
            {([["keep", "Keep their time taken"], ["remove", "They are cancelled, so free their time"]] as const).map(([value, says]) => (
              <label key={value} className={PICK}>
                <input type="radio" name="gone" checked={decided.gone === value} onChange={() => onDecide({ ...decided, gone: value })} className="size-5 accent-dt-ink" />
                {says}
              </label>
            ))}
          </fieldset>
        </Part>
      ) : null}
    </div>
  );
}
