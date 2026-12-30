export type ViewMode = "day" | "month";

/** One day in detail, or the month to get to any other day. */
export function DayOrMonth({ mode, onChoose }: { mode: ViewMode; onChoose: (mode: ViewMode) => void }) {
  return (
    <div className="bg-muted flex rounded-md p-0.5">
      {(["day", "month"] as const).map((m) => (
        <button
          key={m}
          type="button"
          aria-pressed={mode === m}
          onClick={() => onChoose(m)}
          className={`rounded px-2.5 py-1 text-xs capitalize transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:min-h-11 max-sm:px-4 max-sm:text-sm ${
            mode === m ? "bg-background text-foreground font-medium shadow-sm" : "text-muted-foreground"
          }`}
        >
          {m}
        </button>
      ))}
    </div>
  );
}
