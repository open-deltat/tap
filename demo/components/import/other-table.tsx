"use client";

import Link from "next/link";
import { useState } from "react";
import { ASK_ASSISTANT, REQUIRED_COLUMNS, TABLE_COLUMNS, TIME_EXAMPLE, tableTemplate } from "@open-deltat/examples/lib/import/table-form";
import { SaveTable } from "./save-table";

const SAYS = "text-[14px] leading-relaxed text-dt-ink-2";
const optional = TABLE_COLUMNS.filter((c) => !REQUIRED_COLUMNS.includes(c));

/** For whoever has a table and no calendar file: their assistant reads it, or they fill in ours. */
export function OtherTable() {
  const [copied, setCopied] = useState<"yes" | "blocked" | null>(null);
  const copy = () =>
    navigator.clipboard.writeText(ASK_ASSISTANT).then(
      () => setCopied("yes"),
      () => setCopied("blocked")
    );
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <h3 className="text-[15px] font-medium text-dt-ink">Any other table: give this file to your assistant</h3>
        <p className={SAYS}>
          An Excel list, a timetable, a photo of the book at the desk: Claude, ChatGPT or another assistant can read it and asks you where something is unclear.{" "}
          <Link href="/new" className="font-medium text-dt-ink underline underline-offset-4">
            Connect it to your account
          </Link>{" "}
          once, then give it the file with this sentence.
        </p>
        <p className="rounded-2xl bg-dt-sunken px-4 py-3 text-[14px] leading-relaxed text-dt-ink">{ASK_ASSISTANT}</p>
        <button type="button" onClick={() => void copy()} className="inline-flex min-h-11 items-center self-start text-[14.5px] font-semibold text-dt-ink underline underline-offset-4">
          <span aria-live="polite">{copied === "yes" ? "Copied" : copied === "blocked" ? "Your browser blocks that. Select the sentence and copy it" : "Copy the sentence"}</span>
        </button>
      </div>
      <div className="flex flex-col gap-2 text-dt-ink">
        <h3 className="text-[15px] font-medium">Or fill in our table</h3>
        <p className={SAYS}>
          One row for each booking, with {REQUIRED_COLUMNS.join(", ")}, and {optional.join(", ")} if you like. Start and end are written like {TIME_EXAMPLE}. Excel likes to rewrite times, so set those two columns to Text before you type. If a row doesn’t fit, we name it and copy nothing.
        </p>
        <SaveTable name="bookings" says="Download the empty table" table={async () => `\ufeff${tableTemplate()}`} />
      </div>
    </div>
  );
}
