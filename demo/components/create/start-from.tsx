import Link from "next/link";
import { startingPoints } from "@open-deltat/examples/lib/starting-points";
import { cn } from "@/lib/utils";
import { StartCard, startCardClass } from "./start-card";

/** What a calendar can start from, each one a link to the form filled in with it. */
export const StartFrom = ({ title }: { title: string }) => (
  <section aria-labelledby="start-from" className="flex flex-col gap-3">
    <h2 id="start-from" className="text-[1.0625rem] font-semibold tracking-[-0.01em] text-dt-ink">
      {title}
    </h2>
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {startingPoints().map((point) => (
        // The last one is twice as wide, so that seven fill the rows of two and of four.
        <Link key={point.id} href={`/new?from=${point.id}`} className={cn(startCardClass(false), "w-auto last:col-span-2")}>
          <StartCard point={point} />
        </Link>
      ))}
    </div>
  </section>
);
