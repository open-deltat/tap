import { cn } from "@open-deltat/shared/utils";
import type { StreamControl } from "../hooks/use-websocket";

const SAYS: Record<StreamControl["status"], string> = { live: "Live", expiring: "Live", connecting: "Connecting…", paused: "Paused" };

/** That the page is live, and the last thing that happened on it. Its height never changes. */
export function LiveLine({ status, news, newsId, className }: StreamControl & { news: string | null; newsId: number; className?: string }) {
  const isLive = status === "live" || status === "expiring";
  return (
    <div className={cn("flex h-5 items-center gap-3 text-[14px] font-medium", className)}>
      <p className="flex shrink-0 items-center gap-2 text-dt-ink-2">
        <span aria-hidden className={cn("size-2.5 rounded-full", isLive ? "dt-breathe bg-dt-accent" : "bg-dt-ink-3/50")} />
        {SAYS[status]}
      </p>
      <p role="status" className="truncate text-dt-ink">
        {news && (
          <span key={newsId} className="dt-tick inline-block">
            {news}
          </span>
        )}
      </p>
    </div>
  );
}
