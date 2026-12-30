import { Button } from "@open-deltat/examples/components/ui/button";
import type { NotReached } from "@open-deltat/examples/lib/far-booking";
import { AmbientBackground } from "@/components/ambient-background";

/** The name stands, and whoever is behind it cannot be asked at the moment. */
export function NotNow({ name, why, href }: { name: string; why: Exclude<NotReached, "unavailable">; href: string }) {
  return (
    <main className="mx-auto flex w-full max-w-xl flex-col items-start gap-4 px-4 py-16 sm:px-6">
      <AmbientBackground />
      <h1 className="text-[1.75rem] font-semibold tracking-[-0.02em] text-balance text-dt-ink [overflow-wrap:anywhere]">
        {why === "busy" ? "Too many people are asking right now" : `${name} cannot be reached right now`}
      </h1>
      <p className="text-pretty text-dt-ink-2">
        {why === "busy" ? "Wait a moment, then try again." : "Nothing can be booked until it is back. A booking you already have still stands."}
      </p>
      <Button asChild className="h-11">
        {/* Not a Link: the page is asked for anew. */}
        <a href={href}>Try again</a>
      </Button>
    </main>
  );
}
