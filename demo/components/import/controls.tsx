import type { ComponentProps, ReactNode } from "react";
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

export function Choice({ name, checked, onPick, title, children }: { name: string; checked: boolean; onPick: () => void; title: string; children?: ReactNode }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 border-t border-dt-line px-5 py-4 has-[:focus-visible]:bg-dt-sunken sm:px-6">
      <input type="radio" name={name} checked={checked} onChange={onPick} className="mt-0.5 size-5 shrink-0 accent-dt-ink" />
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-medium text-dt-ink">{title}</span>
        {children}
      </span>
    </label>
  );
}

export function Refusal({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="rounded-2xl border border-dt-held/40 bg-dt-held-soft px-4 py-3 text-[14.5px] leading-relaxed text-dt-held-ink">
      {children}
    </p>
  );
}

export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;
