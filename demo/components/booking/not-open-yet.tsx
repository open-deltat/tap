import type { NotOpenYet as Reason } from "@open-deltat/examples/lib/public-bookables";
import { AmbientBackground } from "@/components/ambient-background";
import { sayDay } from "@/components/import/say-day";

/** The booking page of a calendar whose owner still takes bookings somewhere else. */
export function NotOpenYet({ name, reason }: { name: string; reason: Reason }) {
  const day = reason.why === "old calendar" ? reason.until : null;
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-6 py-16">
      <AmbientBackground />
      <h1 className="text-2xl font-semibold tracking-tight text-balance [overflow-wrap:anywhere]">{name}</h1>
      <p className="text-[15px] leading-relaxed text-dt-ink-2">
        {day === null ? "You can’t book here yet. Until this page opens, book the way you always have." : `You can book here from ${sayDay(day)}. Until then, book the way you always have.`}
      </p>
    </main>
  );
}
