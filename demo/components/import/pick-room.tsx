import type { RoomlessLine } from "@open-deltat/examples/lib/import/understand";
import { EntryLine } from "./answer-each";
import { FIELD } from "./controls";
import { Rest, SHOWN } from "./lines";

interface PickRoomProps {
  lines: readonly RoomlessLine[];
  rooms: readonly { readonly id: string; readonly name: string }[];
  onPick: (id: string, room: string) => void;
}

/** Bookings that don't say where they are, each with the room it was put in and a way to pick another. */
export function PickRoom({ lines, rooms, onPick }: PickRoomProps) {
  return (
    <div>
      <ul className="mt-2 flex max-h-[32rem] flex-col divide-y divide-current/15 overflow-y-auto">
        {lines.slice(0, SHOWN).map((l) => (
          <li key={l.id} className="grid gap-x-6 gap-y-2 py-2.5 sm:grid-cols-[1fr_14rem] sm:items-center">
            <EntryLine line={{ ...l, in: l.goesTo === null ? l.in : null }} />
            <select aria-label={`Where “${l.what}” is, ${l.when}`} value={l.goesTo ?? ""} onChange={(e) => onPick(l.id, e.target.value)} className={FIELD}>
              {l.goesTo === null ? <option value="">In several</option> : null}
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </li>
        ))}
      </ul>
      <Rest lines={lines} />
    </div>
  );
}
