import { AmbientBackground } from "@/components/ambient-background";

/** One page for a name nobody has, one that was given up and one we took offline: which it is, is not said. */
export default function NameNotFound() {
  return (
    <main className="mx-auto flex w-full max-w-xl flex-col gap-4 px-4 py-16 sm:px-6">
      <AmbientBackground />
      <h1 className="text-[1.75rem] font-semibold tracking-[-0.02em] text-balance text-dt-ink">This address is not available</h1>
      <p className="text-pretty text-dt-ink-2">
        If you booked a time here, the booking still stands. Ask the people you booked with if you want to change or cancel it. Some bookings are also in{" "}
        <a href="/dashboard/bookings" className="font-medium text-dt-ink underline underline-offset-4">
          your account
        </a>
        .
      </p>
    </main>
  );
}
