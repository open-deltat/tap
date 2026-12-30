import type { Listed } from "@open-deltat/examples/lib/import/understand";

/** Every entry in question with its time, so that its owner finds it again in the old calendar. */
export function Lines({ list }: { list: Listed }) {
  const more = list.count - list.lines.length;
  return (
    <>
      <ul className="mt-2 flex max-h-72 flex-col gap-2 overflow-y-auto overscroll-contain rounded-xl border border-current/15 px-3 py-2.5 text-[14px] leading-snug">
        {list.lines.map((l, i) => (
          <li key={i} className={l.when === null ? undefined : "grid gap-x-4 sm:grid-cols-[12.5rem_1fr]"}>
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
      {more > 0 ? <p className="mt-1.5 text-[13.5px]">and {more.toLocaleString("en")} more, too many to show here.</p> : null}
    </>
  );
}
