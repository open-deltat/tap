import { cn } from "@open-deltat/shared/utils";
import type { StreamControl } from "../hooks/use-websocket";

/** That the page is live, and the last thing that happened on it. Its height never changes. */
export function LiveLine({ status, resume, news, newsId }: StreamControl & { news: string | null; newsId: number }) {
  const isLive = status === "live" || status === "expiring";
  return (
    <div className="flex h-5 items-center justify-between gap-4 text-[13px]">
      {status === "paused" ? (
        <button type="button" onClick={resume} className="relative shrink-0 rounded-sm font-medium text-dt-accent-ink underline underline-offset-4 outline-none after:absolute after:-inset-3 focus-visible:ring-2 focus-visible:ring-dt-action">
          Paused. Go live again
        </button>
      ) : (
        <p className="flex items-center gap-2 font-medium text-dt-ink-2">
          <span aria-hidden className={cn("size-2 rounded-full", isLive ? "dt-breathe bg-dt-accent" : "bg-dt-ink-3/50")} />
          {isLive ? "Live" : "Connecting…"}
        </p>
      )}
      <p role="status" className="truncate font-medium text-dt-ink">
        {news && (
          <span key={newsId} className="dt-tick inline-block">
            {news}
          </span>
        )}
      </p>
    </div>
  );
}
