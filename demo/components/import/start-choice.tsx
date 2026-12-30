"use client";

import type { Start } from "@open-deltat/examples/lib/import/import-service";
import type { OldCalendar } from "./send";
import { Choice, FIELD, PANEL } from "./controls";

/** Picked, but for a day not yet given. */
export type StartPick = Start | { readonly when: "on"; readonly day: null };

// Exactly one of the two calendars takes bookings at any time, or the same hour is sold twice. That
// is the one thing the owner has to decide here.
export function StartChoice({ from, pick, onPick }: { from: OldCalendar["kind"]; pick: StartPick; onPick: (pick: StartPick) => void }) {
  return (
    <fieldset className={PANEL}>
      <legend className="float-left w-full px-5 pt-5 pb-4 text-[17px] font-semibold tracking-[-0.01em] text-dt-ink sm:px-6">When do people start booking here?</legend>
      <div className="clear-both">
        {from === "link" ? (
          <Choice name="start" title="On a day I choose" checked={pick.when === "on"} onPick={() => onPick({ when: "on", day: null })}>
            <span className="mt-0.5 block text-[14px] leading-relaxed text-dt-ink-2">
              Until then people keep booking in your old calendar. We read it every hour, and once more before this one opens, shortly after midnight. Stop your old calendar the evening before.
            </span>
            {pick.when === "on" ? (
              <input
                type="date"
                aria-label="First day people book here"
                value={pick.day ?? ""}
                onChange={(e) => onPick(e.target.value ? { when: "on", day: e.target.value } : { when: "on", day: null })}
                className={`${FIELD} mt-3 max-w-56`}
              />
            ) : null}
          </Choice>
        ) : null}
        <Choice name="start" title={from === "link" ? "Later, I open it myself" : "Later, once my old calendar has stopped"} checked={pick.when === "later"} onPick={() => onPick({ when: "later" })}>
          <span className="mt-0.5 block text-[14px] leading-relaxed text-dt-ink-2">
            {from === "link" ? "It stays closed until you do, and your old calendar is read every hour." : "It stays closed for now. Before you open it, add a newer file, so that nothing booked in between is missing."}
          </span>
        </Choice>
        <Choice name="start" title="Now, my old calendar takes no more bookings" checked={pick.when === "now"} onPick={() => onPick({ when: "now" })} />
      </div>
    </fieldset>
  );
}
