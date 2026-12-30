"use client";

import { useId, useState } from "react";
import { FIELD, PANEL } from "./controls";

const PICK = "flex min-h-11 cursor-pointer items-center gap-3 text-[14.5px] text-dt-ink";

/** Asked of whoever filled in our table: only they know what they didn't get to. Undefined until they say. */
export function AllInTable({ value, onChange }: { value: string | undefined; onChange: (notInTable: string | undefined) => void }) {
  const [isMissing, setMissing] = useState(value !== undefined && value !== "");
  const hint = useId();
  const say = (text: string) => onChange(text.trim() === "" ? undefined : text);
  return (
    <fieldset className={`${PANEL} px-5 py-5 sm:px-6`}>
      {/* Floated, so that it sits inside the panel and not on its edge. */}
      <legend className="float-left w-full text-[1.25rem] font-semibold tracking-[-0.01em] text-dt-ink">Is everything from your old calendar in this table?</legend>
      <div className="clear-both pt-2">
        <label className={PICK}>
          <input
            type="radio"
            name="all-in-table"
            checked={!isMissing && value === ""}
            onChange={() => {
              setMissing(false);
              onChange("");
            }}
            className="size-5 shrink-0 accent-dt-ink"
          />
          Yes, all of it
        </label>
        <label className={PICK}>
          <input
            type="radio"
            name="all-in-table"
            checked={isMissing}
            onChange={() => {
              setMissing(true);
              onChange(undefined);
            }}
            className="size-5 shrink-0 accent-dt-ink"
          />
          No, something is missing
        </label>
        {isMissing ? (
          <div className="mt-2">
            <textarea
              aria-label="What is missing?"
              aria-describedby={hint}
              rows={4}
              maxLength={20_000}
              defaultValue={value}
              onChange={(e) => say(e.target.value)}
              placeholder="Tuesdays 18:00, Court 2, the club’s training"
              className={`${FIELD} h-auto resize-y py-2.5`}
            />
            <p id={hint} className="mt-1.5 text-[13px] leading-relaxed text-dt-ink-3">
              One to a line. These times are not taken here, so you see them again before you switch over.
            </p>
          </div>
        ) : null}
      </div>
    </fieldset>
  );
}
