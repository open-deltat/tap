import type { Line, Listed } from "@open-deltat/examples/lib/import/understand";
import type { UnsureLine } from "@open-deltat/examples/lib/import/unsure";
import { SaveTable } from "./save-table";

/** More than this on a page only slows it down. The rest is in the file. */
export const SHOWN = 200;

export const Download = ({ lines, name, says }: { lines: readonly (Line | UnsureLine)[]; name: string; says: string }) => (
  <SaveTable name={name} says={says} table={async () => (await import("@open-deltat/examples/lib/import/list-file")).listFile(lines)} />
);

/** Where a list is longer than what is shown of it. */
export const Rest = ({ lines }: { lines: readonly Line[] }) =>
  lines.length > SHOWN ? (
    <div className="mt-1 flex flex-wrap items-center gap-x-4 text-[14px]">
      <span>These are the first {SHOWN}.</span>
      <Download lines={lines} name="bookings" says={`Download all ${lines.length.toLocaleString("en")} as a table`} />
    </div>
  ) : null;

/** Every entry in question with its time, so that its owner finds it again in the old calendar. */
export function Lines({ list }: { list: Listed }) {
  return (
    <>
      <ul className="mt-2 flex max-h-72 flex-col gap-2 overflow-y-auto overscroll-contain rounded-xl border border-current/15 px-3 py-2.5 text-[14px] leading-snug">
        {list.lines.slice(0, SHOWN).map((l, i) => (
          <li key={i} className={l.when === null ? undefined : "grid gap-x-4 sm:grid-cols-[15.5rem_1fr]"}>
            {/* Where the time is what we could not read, it stands in `what` as it is written there. */}
            {l.when === null ? null : <span className="tabular-nums">{l.when}</span>}
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <span className="font-medium">{l.what}</span>
              {l.in === null ? null : `, ${l.in}`}
              {l.note === null ? null : <span className="block">{l.note}</span>}
            </span>
          </li>
        ))}
      </ul>
      <Rest lines={list.lines} />
    </>
  );
}
