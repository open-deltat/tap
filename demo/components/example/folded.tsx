import type { ReactNode } from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight } from "lucide-react";

/** A card that shows its title until it is pressed. */
export const Folded = ({ title, children }: { title: string; children: ReactNode }) => (
  <details className="group overflow-hidden rounded-3xl border border-dt-line bg-dt-surface">
    <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 rounded-3xl px-5 py-3 text-[15px] font-medium text-dt-ink outline-none focus-visible:ring-[3px] focus-visible:ring-dt-ink/20 focus-visible:ring-inset sm:px-6 [&::-webkit-details-marker]:hidden">
      {title}
      <ChevronDown className="size-4 shrink-0 text-dt-ink-3 transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none" />
    </summary>
    {children}
  </details>
);

export const RowLink = ({ label, href }: { label: string; href: string }) => (
  <Link
    href={href}
    className="flex min-h-12 items-center justify-between gap-4 border-t border-dt-line px-5 py-2 text-[15px] text-dt-ink outline-none transition-colors hover:bg-dt-sunken focus-visible:bg-dt-sunken focus-visible:ring-[3px] focus-visible:ring-dt-ink/20 focus-visible:ring-inset sm:px-6"
  >
    {label}
    <ChevronRight className="size-4 shrink-0 text-dt-ink-3" />
  </Link>
);
