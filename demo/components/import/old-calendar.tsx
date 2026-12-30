"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { readImportAgain, setImportStart, undoImport } from "@open-deltat/examples/actions/my-imports";
import type { Outcome } from "@open-deltat/examples/lib/bookable-service";
import type { Difference, ImportView, Start } from "@open-deltat/examples/lib/import/import-service";
import { MainButton, QuietButton, Refusal, count } from "./controls";
import { sayDay } from "./say-day";
import { send, type OldCalendar as From } from "./send";

/** In the calendar's own zone: the server draws this first, and it sits in another one than the browser. */
const sayAtIn = (timeZone: string) => {
  const format = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return (at: number) => format.format(at);
};

/** A newer export, read and compared but not yet copied. */
interface Newer {
  readonly from: From;
  readonly gone: "remove" | "keep";
  readonly change: Difference;
}

// What is left to do with the calendar somebody came from: open this one, or bring a newer export.
// It covers every calendar of the same import, because they were one calendar over there.
export function OldCalendar({ from: view, timezone }: { from: ImportView; timezone: string }) {
  const router = useRouter();
  const sayAt = sayAtIn(timezone);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newer, setNewer] = useState<Newer | null>(null);
  const [clashes, setClashes] = useState<Difference["clashes"]>([]);
  const [asking, setAsking] = useState<"undo" | "day" | "unread" | "stale" | null>(null);
  const waiting = view.state.is === "waiting" ? view.state : null;
  const others = view.calendars.length > 1 ? `all ${view.calendars.length} calendars` : null;

  const run = async <T,>(work: () => Promise<Outcome<T>>, then: (value: T) => void) => {
    setBusy(true);
    setError(null);
    const done = await work().catch(() => ({ ok: false, error: "We could not reach the server. Check your connection and try again." }) as const);
    setBusy(false);
    if (!done.ok) return setError(done.error);
    setAsking(null);
    then(done.value);
    router.refresh();
  };

  const start = (when: Start) => run(() => setImportStart(view.id, when), () => toast.success(when.when === "now" ? "Open. People can book now." : "Changed."));
  const openNow = async () => {
    await run(
      async () => {
        const opened = await setImportStart(view.id, { when: "now" });
        // Only a link can fail to be read, and a dead one must not lock the owner out.
        if (!opened.ok && view.readsFrom !== null) setAsking("unread");
        return opened;
      },
      () => toast.success("Open. People can book now.")
    );
  };
  const landed = (d: Difference) => {
    setNewer(null);
    setClashes(d.clashes);
    toast.success(d.add + d.remove === 0 ? "Nothing new in your old calendar." : `${count(d.add, "booking")} added, ${d.remove} removed.`);
  };
  const compare = async (from: From, gone: Newer["gone"]) => {
    setBusy(true);
    setError(null);
    const answer = await send(from, { do: "refresh", importId: view.id, gone, apply: false });
    setBusy(false);
    if (answer.ok) setNewer({ from, gone, change: answer.value });
    else setError(answer.error);
  };
  const copy = (n: Newer) =>
    run(async () => {
      const answer = await send(n.from, { do: "refresh", importId: view.id, gone: n.gone, apply: true });
      return answer.ok ? { ok: true, value: answer.value } : answer;
    }, landed);

  return (
    <section className={waiting ? "flex flex-col gap-4 rounded-3xl border border-dt-line bg-dt-surface px-5 py-5 shadow-dt-surface sm:px-6" : "flex flex-col gap-3"}>
      {waiting ? (
        <div>
          <h2 className="text-balance text-[1.25rem] font-semibold tracking-[-0.01em] text-dt-ink">{waiting.until === null ? "Not open yet" : `Opens ${sayDay(waiting.until)}`}</h2>
          <p className="mt-1 text-[14.5px] leading-relaxed text-dt-ink-2">
            Until {waiting.until === null ? "you open it" : "then"}, people keep booking in your old calendar.
            {view.readsFrom === null ? ` Last file from ${sayAt(view.lastRead.at)}.` : ` We read ${view.readsFrom} every hour, last on ${sayAt(view.lastRead.at)}.`}
          </p>
        </div>
      ) : (
        <p className="text-sm text-dt-ink-2">This came from another calendar on {sayAt(view.lastRead.at)}. If more was booked there, add a newer file. Nothing is ever there twice.</p>
      )}

      {view.lastRead.problem ? <Refusal>{view.lastRead.problem}</Refusal> : null}
      {error ? <Refusal>{error}</Refusal> : null}
      {clashes.length > 0 ? (
        <Refusal>
          Sold in both calendars, so talk to one of the two people:
          <ul className="mt-1 list-disc pl-5">
            {clashes.map((c, i) => (
              <li key={i} className="[overflow-wrap:anywhere]">
                {[c.when, c.title].filter((x) => x !== null).join(", ")}
              </li>
            ))}
          </ul>
        </Refusal>
      ) : null}

      {newer ? (
        <NewerExport newer={newer} busy={busy} onGone={(gone) => void compare(newer.from, gone)} onCopy={() => void copy(newer)} onLeave={() => setNewer(null)} />
      ) : asking === "undo" ? (
        <Asked says={`This deletes ${others ?? "this calendar"} here with every booking brought over. Your old calendar stays as it is.`} yes={others ? `Delete ${others}` : "Delete this calendar"} busy={busy} onYes={() => void run(() => undoImport(view.id), () => router.push("/dashboard"))} onNo={() => setAsking(null)} />
      ) : asking === "unread" ? (
        <Asked says="You can open it without reading your old calendar again. Whatever was booked there since the last reading is then missing here." yes="Open without reading" busy={busy} onYes={() => void start({ when: "now", unread: true })} onNo={() => setAsking(null)} />
      ) : asking === "stale" ? (
        <Asked says={`Was anything booked in your old calendar since ${sayAt(view.lastRead.at)}? Then add a newer file first, or it is missing here.`} yes="Nothing new, open it" busy={busy} onYes={() => void openNow()} onNo={() => setAsking(null)} />
      ) : (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          {waiting ? (
            <MainButton busy={busy} onClick={() => (view.readsFrom === null ? setAsking("stale") : void openNow())}>
              {others ? `Open ${others} now` : "Open it now"}
            </MainButton>
          ) : null}
          {view.readsFrom === null ? (
            <label className="inline-flex min-h-11 cursor-pointer items-center rounded-full px-1 text-[14px] font-medium text-dt-ink-2 underline-offset-4 has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-dt-ink/30 hover:text-dt-ink hover:underline">
              Add a newer file
              <input
                type="file"
                accept=".ics,.ical,.csv,.tsv,.txt,.zip,text/calendar,text/csv,application/zip"
                disabled={busy}
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void compare({ kind: "file", file }, "keep");
                }}
              />
            </label>
          ) : (
            <>
              <QuietButton disabled={busy} onClick={() => void run(() => readImportAgain(view.id), landed)}>
                Read it again now
              </QuietButton>
              <QuietButton disabled={busy} onClick={() => setAsking("day")} aria-expanded={asking === "day"}>
                Change the day
              </QuietButton>
            </>
          )}
          {waiting ? (
            <QuietButton disabled={busy} onClick={() => setAsking("undo")}>
              Take it back
            </QuietButton>
          ) : null}
          {asking === "day" ? (
            <input
              type="date"
              aria-label="First day people book here"
              defaultValue={waiting?.until ?? ""}
              onChange={(e) => {
                if (e.target.value) void start({ when: "on", day: e.target.value });
              }}
              className="h-11 w-full rounded-xl border border-dt-line-strong bg-dt-surface px-3 text-base text-dt-ink outline-none focus-visible:border-dt-ink sm:w-56"
            />
          ) : null}
        </div>
      )}
    </section>
  );
}

function Asked({ says, yes, busy, onYes, onNo }: { says: string; yes: string; busy: boolean; onYes: () => void; onNo: () => void }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-[14.5px] leading-relaxed text-dt-ink">{says}</p>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <MainButton busy={busy} onClick={onYes}>
          {yes}
        </MainButton>
        <QuietButton disabled={busy} onClick={onNo}>
          Leave it as it is
        </QuietButton>
      </div>
    </div>
  );
}

function NewerExport({ newer, busy, onGone, onCopy, onLeave }: { newer: Newer; busy: boolean; onGone: (gone: Newer["gone"]) => void; onCopy: () => void; onLeave: () => void }) {
  const { change: c, gone } = newer;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-[15px] text-dt-ink">
        <span className="font-semibold tabular-nums">{c.add} new</span>, <span className="tabular-nums">{c.unchanged}</span> already here.
      </p>
      {c.missing > 0 ? (
        <fieldset>
          <legend className="text-[14.5px] text-dt-ink">
            {count(c.missing, "booking")} from before {c.missing === 1 ? "is" : "are"} not in this file.
          </legend>
          {([["keep", "Keep them, the file covers only a part"], ["remove", "Remove them, they were cancelled or moved"]] as const).map(([value, says]) => (
            <label key={value} className="flex min-h-11 cursor-pointer items-center gap-3 text-[14.5px] text-dt-ink">
              <input type="radio" name="gone" checked={gone === value} disabled={busy} onChange={() => onGone(value)} className="size-5 accent-dt-ink" />
              {says}
            </label>
          ))}
        </fieldset>
      ) : null}
      {c.newParts.length > 0 ? <Refusal>Not here yet, so their bookings are left out: {c.newParts.join(", ")}. Bring them over as a calendar of their own.</Refusal> : null}
      {c.unreadable.length > 0 ? <Refusal>{count(c.unreadable.length, "entry", "entries")} could not be read and will be missing.</Refusal> : null}
      {c.clashes.length > 0 ? <Refusal>{count(c.clashes.length, "booking")} at a time somebody has booked here. You see which ones after this.</Refusal> : null}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <MainButton busy={busy} onClick={onCopy}>
          {c.add + c.remove === 0 ? "Nothing new, done" : `Add ${c.add}${c.remove > 0 ? ` and remove ${c.remove}` : ""}`}
        </MainButton>
        <QuietButton disabled={busy} onClick={onLeave}>
          Leave it as it is
        </QuietButton>
      </div>
    </div>
  );
}
