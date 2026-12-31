"use client";

import { useId, useState, type DragEvent } from "react";
import { FileUp } from "lucide-react";
import { cn } from "@open-deltat/shared/utils";
import { FIELD, MainButton, PANEL, QuietButton, Refusal } from "./controls";
import { exampleFile } from "./example-calendar";
import { OtherTable } from "./other-table";
import { FILE_TYPES, type OldCalendar } from "./send";

// Where each system keeps its export, for whoever hasn't found it. The menus are the vendors' own and
// move from time to time, so each line says what to look for and not every click.
const WHERE = [
  { from: "Google Calendar", how: "On a computer: Settings, choose the calendar on the left, then “Secret address in iCal format”. That is the link." },
  { from: "Outlook", how: "On the web: Settings, Calendar, Shared calendars, Publish a calendar. Choose “Can view all details” and take the ICS link." },
  { from: "Apple Calendar", how: "On a Mac: choose the calendar, then File, Export. That makes a file." },
  { from: "A booking system", how: "Look for Calendar feed, Sync or iCal. That link is the best way. If it only exports a table, see “I only have a table”." },
] as const;

export function SourcePicker({ busy, error, onPick }: { busy: boolean; error: string | null; onPick: (from: OldCalendar) => void }) {
  const [link, setLink] = useState("");
  const [over, setOver] = useState(false);
  const fileId = useId();
  const linkId = useId();

  const drop = (event: DragEvent) => {
    event.preventDefault();
    setOver(false);
    const file = event.dataTransfer.files[0];
    if (file && !busy) onPick({ kind: "file", file });
  };

  return (
    <div className="flex flex-col gap-4">
      {error ? <Refusal>{error}</Refusal> : null}
      <section className={PANEL}>
        <form
          className="px-5 py-6 sm:px-6"
          onSubmit={(event) => {
            event.preventDefault();
            if (link.trim()) onPick({ kind: "link", url: link.trim() });
          }}
        >
          <label htmlFor={linkId} className="text-[15px] font-medium text-dt-ink">
            Your calendar’s link
          </label>
          <div className="mt-2 flex flex-col gap-3 sm:flex-row">
            <input
              id={linkId}
              value={link}
              onChange={(e) => setLink(e.target.value)}
              placeholder="https://…/basic.ics"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              className={cn(FIELD, "h-12 shrink-0 sm:min-w-0 sm:flex-1 sm:shrink")}
            />
            <MainButton type="submit" busy={busy} className="shrink-0">
              {busy ? "Reading your calendar" : "Read my calendar"}
            </MainButton>
          </div>
        </form>
        <div className="border-t border-dt-line px-5 py-6 sm:px-6">
          <label
            htmlFor={fileId}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={drop}
            className={cn(
              "flex min-h-28 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed px-4 py-5 text-center transition-colors has-[:focus-visible]:border-dt-ink",
              over ? "border-dt-ink bg-dt-sunken" : "border-dt-line-strong hover:bg-dt-sunken"
            )}
          >
            <FileUp className="size-5 text-dt-ink-2" />
            <span className="text-[15px] font-medium text-dt-ink">Choose a file</span>
            <span className="text-[13px] text-dt-ink-3">.ics, the .zip from Google or from Δt, or our own table filled in</span>
            <input
              id={fileId}
              type="file"
              accept={FILE_TYPES}
              disabled={busy}
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                // Emptied, so that choosing the same file again after changing it is a choice again.
                e.target.value = "";
                if (file) onPick({ kind: "file", file });
              }}
            />
          </label>
        </div>
        <details className="group border-t border-dt-line">
          <summary className="flex min-h-12 cursor-pointer items-center px-5 text-[14px] font-medium text-dt-ink-2 hover:text-dt-ink sm:px-6">Where do I find it?</summary>
          <dl className="flex flex-col gap-3 px-5 pb-5 sm:px-6">
            {WHERE.map((w) => (
              <div key={w.from}>
                <dt className="text-[14px] font-medium text-dt-ink">{w.from}</dt>
                <dd className="text-[14px] leading-relaxed text-dt-ink-2">{w.how}</dd>
              </div>
            ))}
          </dl>
        </details>
        <details className="border-t border-dt-line">
          <summary className="flex min-h-12 cursor-pointer items-center px-5 text-[14px] font-medium text-dt-ink-2 hover:text-dt-ink sm:px-6">I only have a table</summary>
          <div className="px-5 pt-1 pb-5 sm:px-6">
            <OtherTable />
          </div>
        </details>
      </section>
      <p className="px-1 text-[13.5px] leading-relaxed text-dt-ink-3">Names and emails in it are shown to you only. Nothing is written to your old calendar.</p>
      <QuietButton className="self-start" disabled={busy} onClick={() => onPick({ kind: "example", file: exampleFile(new Date()) })}>
        Try it with a made-up calendar
      </QuietButton>
    </div>
  );
}
