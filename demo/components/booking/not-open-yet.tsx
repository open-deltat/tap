import { AmbientBackground } from "@/components/ambient-background";

/** The booking page of a calendar that its owner has not opened yet. Only they get to see it. */
export function NotOpenYet({ name }: { name: string }) {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-6 py-16">
      <AmbientBackground />
      <h1 className="text-2xl font-semibold tracking-tight text-balance [overflow-wrap:anywhere]">{name}</h1>
      <p className="text-[15px] leading-relaxed text-dt-ink-2">People can book here once this calendar is open, which you do in your dashboard. Until then this page is only there for you, and everybody else is told that there is no such page.</p>
    </main>
  );
}
