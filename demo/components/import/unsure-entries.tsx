import type { Listed } from "@open-deltat/examples/lib/import/understand";
import { grouped, notCopied, type UnsureGroup, type UnsureLine } from "@open-deltat/examples/lib/import/unsure";
import { count } from "./controls";
import { Download, Lines } from "./lines";

/** A longer list than this is summed up by room and day as well. */
const FEW = 12;

function Group({ group, lines }: { group: UnsureGroup; lines: readonly UnsureLine[] }) {
  return (
    // What can be sold twice is never folded away: the owner says further down that they have seen it.
    <details open={!group.copied || group.count <= FEW}>
      <summary className="flex min-h-11 cursor-pointer items-center font-medium underline underline-offset-4">
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {group.reason.charAt(0).toUpperCase()}
          {group.reason.slice(1)}
          <span className="tabular-nums"> ({group.count.toLocaleString("en")})</span>
        </span>
      </summary>
      {group.count > FEW ? (
        <ul className="mb-3 flex max-h-40 flex-col overflow-y-auto overscroll-contain text-[14px] tabular-nums">
          {group.places.map((p, i) => (
            <li key={i}>
              {[p.in, p.day ?? "no day given"].filter((x) => x !== null).join(", ")}: {p.count.toLocaleString("en")}
            </li>
          ))}
        </ul>
      ) : null}
      <Lines list={{ count: group.count, lines }} />
    </details>
  );
}

/** What was not surely understood: first those whose time can be sold here, each kind by its reason, then by room and day. */
export function UnsureEntries({ list }: { list: Listed<UnsureLine> }) {
  const free = notCopied(list.lines);
  const groups = grouped(list.lines);
  const parts = [
    { copied: false, n: free, says: `${count(free, "entry", "entries")} not copied`, more: free === 1 ? "That time can be booked here. If it is taken, correct it in your old calendar, or book it here yourself." : "Those times can be booked here. Where one is taken, correct it in your old calendar, or book it here yourself." },
    { copied: true, n: list.count - free, says: `${count(list.count - free, "entry", "entries")} to look at`, more: "What was copied here may not be what you mean." },
  ];
  return (
    <div className="flex flex-col gap-4">
      {parts
        .filter((p) => p.n > 0)
        .map((p) => (
          <div key={p.says}>
            <h4 className="font-semibold tabular-nums">{p.says}</h4>
            <p>{p.more}</p>
            {groups
              .filter((g) => g.copied === p.copied)
              .map((g) => (
                <Group key={g.reason} group={g} lines={list.lines.filter((l) => l.copied === g.copied && l.reason === g.reason)} />
              ))}
          </div>
        ))}
      {list.count > FEW ? <Download lines={list.lines} name="not-sure" says={`Download all ${list.count.toLocaleString("en")} as a table`} /> : null}
    </div>
  );
}
