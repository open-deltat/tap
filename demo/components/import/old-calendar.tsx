"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { undoImport } from "@open-deltat/examples/actions/my-imports";
import type { Difference, ImportView } from "@open-deltat/examples/lib/import/import-service";
import { notBlocked } from "@open-deltat/examples/lib/import/unsure";
import { MainButton, QuietButton, Refusal } from "./controls";
import { Differences, type Decided } from "./differences";
import { FILE_TYPES, NO_ANSWER, send, type OldCalendar as From } from "./send";

/** What the old calendar is compared by: a newer file, its link read again, or the owner's word that nothing changed. */
type Newer = { readonly from: From | null; readonly nothingChanged: boolean };

interface Compared {
  readonly newer: Newer;
  readonly difference: Difference;
  /** The decisions `difference` was worked out with. */
  readonly with: Decided;
}

const AS_FOUND: Decided = { gone: "keep", goneEach: {}, roomFor: {}, rooms: {}, freeDays: {}, until: null };
const CLOSED = "flex flex-col gap-4 rounded-3xl border border-dt-line bg-dt-surface px-5 py-5 shadow-dt-surface sm:px-6";

// Moving from the old calendar to this one: compare the two, show the owner what is different, and
// open on their yes. It covers every calendar of the same import, because they were one over there.
export function OldCalendar({ from: view, onSwitched }: { from: ImportView; onSwitched?: (view: ImportView) => void }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [compared, setCompared] = useState<Compared | null>(null);
  const [decided, setDecided] = useState<Decided>(AS_FOUND);
  const [asking, setAsking] = useState<"undo" | "newer" | null>(null);
  /** The differences whose uncopied entries the owner has said yes to. */
  const [accepted, setAccepted] = useState<string | null>(null);
  const free = compared ? notBlocked(compared.difference.unsure.lines, compared.difference.free) : 0;
  const many = view.calendars.length;
  const all = many === 1 ? null : many === 2 ? "both calendars" : `all ${many} calendars`;
  const readAt = view.readAtSays;
  const isUndecided = compared !== null && compared.with !== decided;

  const look = async (newer: Newer, decisions: Decided) => {
    setBusy(true);
    setError(null);
    const answer = await send(newer.from, { do: "look", importId: view.id, nothingChanged: newer.nothingChanged, ...decisions });
    setBusy(false);
    if (answer.ok) {
      setAsking(null);
      setDecided(decisions);
      return setCompared({ newer, difference: answer.value, with: decisions });
    }
    setError(answer.error);
    // A link that no longer answers must not lock the owner out.
    if (compared === null) setAsking("newer");
  };

  const switchOver = async ({ newer, difference, with: decisions }: Compared) => {
    if (free > 0 && accepted !== difference.seen) return setError("Some entries of your old calendar are not copied. Tick above that you have seen them.");
    setBusy(true);
    setError(null);
    const answer = await send(newer.from, { do: "switch", importId: view.id, nothingChanged: newer.nothingChanged, ...decisions, seen: difference.seen, notCopied: free });
    setBusy(false);
    if (!answer.ok) return setError(answer.error);
    if (!answer.value.switched) {
      setCompared({ newer, difference: answer.value.difference, with: decisions });
      return setError("Your old calendar changed while you were looking, so nothing was done yet. What you see above is now what it says. Look through it once more.");
    }
    setCompared(null);
    toast.success(view.open ? "Up to date." : "Open. People can book now.");
    onSwitched?.(answer.value.import);
    router.refresh();
  };

  const undo = async () => {
    setBusy(true);
    setError(null);
    const done = await undoImport(view.id).catch(() => ({ ok: false, error: NO_ANSWER }) as const);
    setBusy(false);
    if (!done.ok) return setError(done.error);
    router.push("/dashboard");
    router.refresh();
  };

  const leave = () => {
    setCompared(null);
    setAsking(null);
    setError(null);
  };

  const newerFile = (
    <label className="inline-flex min-h-11 cursor-pointer items-center rounded-full border border-dt-line-strong px-5 text-[14.5px] font-medium text-dt-ink has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-dt-ink/30 hover:bg-dt-sunken">
      Add a newer file
      <input
        type="file"
        accept={FILE_TYPES}
        disabled={busy}
        className="sr-only"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void look({ from: { kind: "file", file }, nothingChanged: false }, AS_FOUND);
        }}
      />
    </label>
  );

  if (view.opening) {
    const isOpen = view.calendars.filter((c) => c.open);
    return (
      <section className={CLOSED}>
        <div>
          <h2 className="text-balance text-[1.25rem] font-semibold tracking-[-0.01em] text-dt-ink">Opening</h2>
          <p className="mt-1 text-[14.5px] leading-relaxed text-dt-ink-2">
            Something cut this off after you said yes. {isOpen.length > 0 ? `People can book on ${isOpen.map((c) => `“${c.name}”`).join(", ")} already. ` : null}The rest opens by itself, usually within seconds.
          </p>
        </div>
        <div>
          <QuietButton onClick={() => router.refresh()}>Look again</QuietButton>
        </div>
      </section>
    );
  }

  return (
    <section id="switch-over" className={view.open ? "flex flex-col gap-3" : CLOSED}>
      {view.open ? (
        <p className="text-sm text-dt-ink-2">This came from another calendar, last read on {readAt}. If more was booked there, add a newer file. Nothing is ever there twice.</p>
      ) : (
        <div>
          <h2 className="text-balance text-[1.25rem] font-semibold tracking-[-0.01em] text-dt-ink">{compared ? "What changed since the copy" : "Not open yet"}</h2>
          {compared || asking ? null : (
            <p className="mt-1 text-[14.5px] leading-relaxed text-dt-ink-2">
              Copied on {readAt}. When you want to move, stop your old calendar from taking bookings first. Then switch over: you see what changed there since the copy, and {all ? "they open" : "it opens"} when you say so.
            </p>
          )}
          {view.text && !compared && !asking ? (
            <p className="mt-2 text-[14px] leading-relaxed text-dt-ink-2">
              {view.text.deleted
                ? "The names and titles of entries that were not copied were deleted after 30 days. Add a newer file to see them again."
                : `The names and titles of entries that were not copied stay here until you switch over, or until ${view.text.on} at the latest.`}
            </p>
          ) : null}
        </div>
      )}

      {error && !compared ? <Refusal>{error}</Refusal> : null}

      {compared ? (
        <>
          <Differences
            d={compared.difference}
            decided={decided}
            busy={busy}
            onDecide={(next) => {
              setDecided(next);
              setError(null);
            }}
          />
          {compared.difference.opens ? (
            <p className="border-t border-dt-line pt-4 text-[14.5px] leading-relaxed text-dt-ink">
              <span className="font-semibold">Has your old calendar stopped taking bookings?</span> One made there from now on would be missing here.
            </p>
          ) : null}
          {free > 0 && !isUndecided ? (
            <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-2xl border border-dt-held/40 bg-dt-held-soft px-4 py-3 text-[14.5px] leading-relaxed text-dt-held-ink">
              <input
                type="checkbox"
                checked={accepted === compared.difference.seen}
                onChange={(e) => {
                  setError(null);
                  setAccepted(e.target.checked ? compared.difference.seen : null);
                }}
                className="mt-0.5 size-5 shrink-0 accent-dt-ink"
              />
              <span>
                I have looked through the {free === 1 ? "one entry that is" : `${free.toLocaleString("en")} entries that are`} not copied. {free === 1 ? "Its time" : "Their times"} can be booked here.
              </span>
            </label>
          ) : null}
          {/* Beside the button that was pressed: the list above it can be long. */}
          {error ? <Refusal>{error}</Refusal> : null}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <MainButton busy={busy} onClick={() => void (isUndecided ? look(compared.newer, decided) : switchOver(compared))}>
              {isUndecided ? "Show what that changes" : compared.difference.opens ? `It has stopped, open ${all ?? "it"}` : "Bring this up to date"}
            </MainButton>
            <QuietButton disabled={busy} onClick={leave}>
              Leave it as it is
            </QuietButton>
          </div>
        </>
      ) : asking === "undo" ? (
        <div className="flex flex-col gap-3">
          <p className="text-[14.5px] leading-relaxed text-dt-ink">This deletes {all ?? "this calendar"} here with every booking brought over. Your old calendar stays as it is.</p>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <MainButton busy={busy} onClick={() => void undo()}>
              {all ? `Delete ${all}` : "Delete this calendar"}
            </MainButton>
            <QuietButton disabled={busy} onClick={leave}>
              Leave it as it is
            </QuietButton>
          </div>
        </div>
      ) : asking === "newer" ? (
        <div className="flex flex-col gap-3">
          <p className="text-[14.5px] leading-relaxed text-dt-ink">Was anything booked, moved or cancelled in your old calendar since {readAt}? Then export it again, or that is missing here. If your assistant read a table for you, give it the newer table and ask it to switch over.</p>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            {newerFile}
            <QuietButton disabled={busy} onClick={() => void look({ from: null, nothingChanged: true }, AS_FOUND)}>
              Nothing changed since then
            </QuietButton>
            <QuietButton disabled={busy} onClick={leave}>
              Leave it as it is
            </QuietButton>
          </div>
        </div>
      ) : view.open ? (
        <div>{newerFile}</div>
      ) : (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <MainButton busy={busy} onClick={() => (view.readsFrom === null ? setAsking("newer") : void look({ from: null, nothingChanged: false }, AS_FOUND))}>
            Switch over now
          </MainButton>
          <QuietButton disabled={busy} onClick={() => setAsking("undo")}>
            Take it back
          </QuietButton>
        </div>
      )}
    </section>
  );
}
