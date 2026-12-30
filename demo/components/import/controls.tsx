import { useState, type ComponentProps, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@open-deltat/shared/utils";

// The few controls the import screens share: 44 px high, and 16 px text on a phone so that it doesn't zoom.

export const FIELD =
  "h-11 w-full min-w-0 rounded-xl border border-dt-line-strong bg-dt-surface px-3 text-base text-dt-ink outline-none transition-colors placeholder:text-dt-ink-3 focus-visible:border-dt-ink sm:text-[14.5px]";

export const PANEL = "overflow-hidden rounded-3xl border border-dt-line bg-dt-surface shadow-dt-surface";

export function MainButton({ busy, children, className, ...props }: ComponentProps<"button"> & { busy?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      disabled={busy || props.disabled}
      className={cn(
        "inline-flex min-h-12 items-center justify-center gap-2 rounded-full bg-dt-ink px-6 py-2 text-[15px] font-semibold text-dt-on-ink outline-none transition-[background-color,transform] duration-150 hover:bg-dt-ink/85 focus-visible:ring-[3px] focus-visible:ring-dt-ink/30 active:scale-[0.97] disabled:opacity-60 motion-reduce:transition-none",
        className
      )}
    >
      {busy ? <Loader2 className="size-4 animate-spin" /> : null}
      {children}
    </button>
  );
}

export function QuietButton({ className, ...props }: ComponentProps<"button">) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        "inline-flex min-h-11 items-center rounded-full px-1 text-[14px] font-medium text-dt-ink-2 underline-offset-4 outline-none transition-colors hover:text-dt-ink hover:underline focus-visible:ring-[3px] focus-visible:ring-dt-ink/30 disabled:opacity-60",
        className
      )}
    />
  );
}

/** One thing to check: what it is on the left, the answer on the right, and where the guess came from below it. */
export function Row({ label, from, children }: { label: ReactNode; from?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid gap-2 border-t border-dt-line px-5 py-4 sm:grid-cols-[11rem_1fr] sm:gap-5 sm:px-6">
      <div className="text-[14px] font-medium text-dt-ink sm:pt-3">{label}</div>
      <div className="min-w-0">
        {children}
        {from ? <p className="mt-1.5 text-[13px] text-dt-ink-3">{from}</p> : null}
      </div>
    </div>
  );
}

/** One of a few answers, in a row that is easy to hit. */
export function Choice({ name, checked, onPick, children }: { name: string; checked: boolean; onPick: () => void; children: ReactNode }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3 text-[15px] text-dt-ink">
      <input type="radio" name={name} checked={checked} onChange={onPick} className="size-5 shrink-0 accent-dt-ink" />
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </label>
  );
}

const DAY_MS = 86_400_000;
/** A day no later than `latest`, or than a year ahead. Sent when the owner leaves the field, because a date is typed bit by bit. */
export function DayField({ label, value, earliest, latest, onChange }: { label: string; value: string; earliest?: string; latest?: string; onChange: (date: string) => void }) {
  const [text, setText] = useState(value);
  const [[today, yearAhead]] = useState(() => [0, 365].map((n) => new Date(Date.now() + n * DAY_MS).toISOString().slice(0, 10)));
  return (
    <input
      type="date"
      aria-label={label}
      min={earliest ?? today}
      max={latest ?? yearAhead}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        if (text === "") setText(value);
        else if (text !== value) onChange(text);
      }}
      className={cn(FIELD, "max-w-56 tabular-nums")}
    />
  );
}

export function Refusal({ children }: { children: ReactNode }) {
  return (
    // A table can have many bad rows, a line for each reason.
    <p role="alert" className="max-h-96 overflow-y-auto whitespace-pre-line rounded-2xl border border-dt-held/40 bg-dt-held-soft px-4 py-3 text-[14.5px] leading-relaxed text-dt-held-ink [overflow-wrap:anywhere]">
      {children}
    </p>
  );
}

/** How a time is taken here by hand, in the words that stand on the calendar's page (live-schedule.tsx, closed-for-once.tsx). */
export const CLOSE_HERE = "close it here: on the page of the copied calendar press “Month”, then the day, then “Close some hours”. With a plan, press the time and the table there, then for example “Close Table 1 at 09:00”.";

export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;
