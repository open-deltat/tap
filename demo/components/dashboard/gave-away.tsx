import Link from "next/link";
import { AmbientBackground } from "@/components/ambient-background";

/** The page of a calendar that its visitor gave to somebody else. Nothing of the calendar is on it, not even its name. */
export function GaveAway({ at }: { at: number }) {
  return (
    <main className="mx-auto flex w-full max-w-xl flex-col items-start gap-4 px-6 py-16 sm:py-24">
      <AmbientBackground />
      <h1 className="text-2xl font-semibold tracking-tight text-balance sm:text-3xl">You gave this calendar away</h1>
      <p className="text-[16px] leading-relaxed text-dt-ink-2">
        Its new owner took it over on {new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" }).format(at)}. The calendar and its bookings are theirs now.
      </p>
      <Link href="/dashboard" className="inline-flex min-h-11 items-center font-medium text-dt-ink underline underline-offset-4">
        Go to your calendars
      </Link>
    </main>
  );
}
