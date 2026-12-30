import type { Line, Listed } from "@open-deltat/examples/lib/import/understand";
import type { UnsureLine } from "@open-deltat/examples/lib/import/unsure";

/** More than this on a page only slows it down. The rest is in the file. */
const SHOWN = 200;

export function Download({ lines, name, says }: { lines: readonly (Line | UnsureLine)[]; name: string; says: string }) {
  const save = async () => {
    const { listFile } = await import("@open-deltat/examples/lib/import/list-file");
    const url = URL.createObjectURL(new Blob([listFile(lines)], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${name}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <button type="button" onClick={() => void save()} className="inline-flex min-h-11 items-center self-start text-[14.5px] font-semibold underline underline-offset-4">
      {says}
    </button>
  );
}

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
      {list.count > SHOWN ? (
        <div className="mt-1 flex flex-wrap items-center gap-x-4 text-[14px]">
          <span>These are the first {SHOWN}.</span>
          <Download lines={list.lines} name="bookings" says={`Download all ${list.count.toLocaleString("en")} as a table`} />
        </div>
      ) : null}
    </>
  );
}
