import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { ExampleMark } from "./example-mark";

/** Above the booking page of an example, which looks like a real one and is not. */
export const ExampleBar = ({ id }: { id: string }) => (
  <div className="border-b border-dt-line bg-dt-surface">
    <div className="mx-auto flex min-h-12 w-full max-w-6xl flex-wrap items-center justify-between gap-x-4 px-4 pt-2 sm:px-6 sm:pt-0">
      <p className="flex items-center gap-2.5 text-[13.5px] text-dt-ink-2">
        <ExampleMark />
        Only you see this page
      </p>
      <Link href={`/dashboard/c/${id}`} className="inline-flex min-h-11 items-center gap-1.5 text-[13.5px] font-medium text-dt-ink-2 hover:text-dt-ink">
        <ArrowLeft className="size-3.5" /> Back to its bookings
      </Link>
    </div>
  </div>
);
