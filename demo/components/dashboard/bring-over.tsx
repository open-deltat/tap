import Link from "next/link";
import { ChevronRight } from "lucide-react";

/** The way in for somebody who already takes bookings elsewhere. */
export function BringOver() {
  return (
    <Link
      href="/dashboard/import"
      className="flex items-center gap-4 rounded-3xl border border-dt-line bg-dt-surface px-5 py-5 shadow-dt-surface outline-none transition-colors hover:border-dt-line-strong focus-visible:ring-[3px] focus-visible:ring-dt-ink/30 sm:px-6"
    >
      <span className="min-w-0 flex-1">
        <span className="block text-balance text-[1.25rem] font-semibold tracking-[-0.01em] text-dt-ink">Bring your calendar over</span>
        <span className="mt-1 block text-[14.5px] leading-relaxed text-dt-ink-2">From Google, Outlook, Apple or your booking system, with the bookings already in it.</span>
      </span>
      <ChevronRight className="size-5 shrink-0 text-dt-ink-3" />
    </Link>
  );
}
