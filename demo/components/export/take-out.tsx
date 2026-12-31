"use client";

import Link from "next/link";
import { useState } from "react";
import { exportFileName } from "@open-deltat/examples/lib/export/file-name";
import { saveFile } from "@/lib/save-file";
import { MainButton, Refusal } from "@/components/import/controls";
import { NO_ANSWER } from "@/components/import/send";

type State = { readonly is: "ready" | "busy" | "saved" } | { readonly is: "refused"; readonly why: string };

/** The way out: one calendar, or without `calendarId` all of them, as one .zip. */
export function TakeOut({ calendarId, children }: { calendarId?: string; children: string }) {
  const [state, setState] = useState<State>({ is: "ready" });

  // Fetched and not a plain link, so that a refusal is said here and not on an empty page.
  const take = async () => {
    setState({ is: "busy" });
    try {
      const answer = await fetch(`/api/export${calendarId === undefined ? "" : `?${new URLSearchParams({ calendar: calendarId })}`}`);
      if (!answer.ok) {
        const { error }: { error: string } = await answer.json();
        return setState({ is: "refused", why: error });
      }
      saveFile(exportFileName(Date.now()), await answer.blob());
      setState({ is: "saved" });
    } catch {
      setState({ is: "refused", why: NO_ANSWER });
    }
  };

  return (
    <div className="flex flex-col items-start gap-3">
      <p className="max-w-prose text-pretty text-[14.5px] leading-relaxed text-dt-ink-2">
        One .zip with every booking still ahead: for any calendar program, as a table, and with your hours, prices, tables, people and rooms for another account here or your own server.
      </p>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
        <MainButton busy={state.is === "busy"} onClick={() => void take()} className="border border-dt-line-strong bg-transparent text-dt-ink hover:bg-dt-sunken">
          {state.is === "busy" ? "Collecting your bookings" : children}
        </MainButton>
        <Link href="/docs/guides/take-your-calendar" className="inline-flex min-h-11 items-center text-[14px] font-medium text-dt-ink-2 underline underline-offset-4 hover:text-dt-ink">
          What is in it
        </Link>
      </div>
      {state.is === "refused" ? <Refusal>{state.why}</Refusal> : null}
      <p role="status" className="text-[14px] text-dt-ink-2 empty:hidden">
        {state.is === "saved" ? "Downloaded. Your guests’ names and emails are in it, so keep it safe." : null}
      </p>
    </div>
  );
}
