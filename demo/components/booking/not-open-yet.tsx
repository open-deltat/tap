import { AmbientBackground } from "@/components/ambient-background";

/** The booking page of a calendar whose owner still takes bookings somewhere else. */
export function NotOpenYet({ name }: { name: string }) {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-6 py-16">
      <AmbientBackground />
      <h1 className="text-2xl font-semibold tracking-tight text-balance [overflow-wrap:anywhere]">{name}</h1>
      <p className="text-[15px] leading-relaxed text-dt-ink-2">You can’t book here yet. Until this page opens, book the way you always have.</p>
    </main>
  );
}
