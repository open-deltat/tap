import Link from "next/link";
import { SignOutButton } from "@/components/dashboard/sign-out-button";

// The top of the signed-in pages: the calendars you own and the bookings you made, each one click
// from the other, and the search. Search is linked here and not from the site's navigation while few
// calendars are listed: a first visitor would find it empty.

const PAGES = {
  calendars: { title: "Your calendars", href: "/dashboard" },
  bookings: { title: "Your bookings", href: "/dashboard/bookings" },
} as const;

export function DashboardHeader({ page }: { page: keyof typeof PAGES }) {
  const other = PAGES[page === "calendars" ? "bookings" : "calendars"];
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <h1 className="text-balance text-[1.75rem] font-semibold tracking-[-0.02em] text-dt-ink">{PAGES[page].title}</h1>
      <div className="flex items-center gap-4">
        <Link href={other.href} className="py-2 text-sm font-medium text-dt-ink-2 transition-colors hover:text-dt-ink">
          {other.title}
        </Link>
        <Link href="/search" className="py-2 text-sm font-medium text-dt-ink-2 transition-colors hover:text-dt-ink">
          Search
        </Link>
        <SignOutButton />
      </div>
    </div>
  );
}
