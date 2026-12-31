"use client";

import { Suspense, use, useEffect, useRef, type ComponentProps, type ReactNode } from "react";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { Button } from "@open-deltat/examples/components/ui/button";
import { cn } from "@/lib/utils";
import type { Answer } from "@/components/search/answer";
import { clockOf, type Hours } from "@/components/search/clock";
import { distanceOf, firstFree, hrefOf, type Free, type Row } from "@/components/search/rows";
import { widerSearches } from "@/components/search/search-request";
import type { Search, SearchPage } from "@/components/search/use-search";

// What every look says the same way about the answer: whose places these are, what is an example, and
// what to do when there is nothing.

export interface LookProps extends SearchPage {
  readonly answer: Promise<Answer | null>;
}

export type Found = Extract<Answer, { state: "found" }>;

interface ResultsProps {
  readonly answer: Promise<Answer | null>;
  readonly search: Search;
  readonly children: (found: Found) => ReactNode;
}

/** The place the answer comes into. `waiting` is there until it does. */
export function Results({ waiting, className, ...props }: ResultsProps & { waiting: ReactNode; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const { search, askedHere } = props.search;
  // On a phone the answer lands below the button. Whoever pressed it is taken there, and whoever
  // opened a link is left where they are.
  useEffect(() => {
    const top = box.current?.getBoundingClientRect().top ?? 0;
    if (askedHere && top > window.innerHeight * 0.7) {
      box.current?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "start" });
    }
  }, [search, askedHere]);
  return (
    // As tall as a phone's screen from the start, or the page is too short to be scrolled to it.
    <div ref={box} className={cn("max-lg:min-h-[calc(100svh-5rem)]", className)}>
      <Suspense key={search} fallback={waiting}>
        <Answered {...props} />
      </Suspense>
    </div>
  );
}

/** Says the answer when it is a refusal or empty, and leaves the rest to the look. */
function Answered({ answer, search, children }: ResultsProps) {
  const got = use(answer);
  if (!got) return null;
  if (got.state === "refused") {
    return (
      <p role="alert" className="text-dt-ink">
        {got.error}
      </p>
    );
  }
  return got.rows.length === 0 ? <Nothing near={got.near} farther={got.farther} search={search} /> : children(got);
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function Heading({ found: { rows, near, farther }, hours, className }: { found: Found; hours: Hours; className?: string }) {
  const examples = rows.every((row) => row.source.kind === "example");
  const free = rows.filter((row) => firstFree(row, hours)).length;
  const title = examples
    ? `Nobody near ${near} is listed yet. Here are examples to try.`
    : free > 0
      ? `${plural(free, "place", "places")} free near ${near}`
      : `Nothing free near ${near} from ${clockOf(hours.from)} to ${clockOf(hours.to)}`;
  const more = examples
    ? "You can really book them. A booking is cancelled again after 30 seconds."
    : [
        "Times are by the clock of each place.",
        farther > 0 && `${plural(farther, "place", "places")} farther away not looked at.`,
      ]
        .filter(Boolean)
        .join(" ");
  return (
    <div role="status" className={cn("flex flex-col gap-1", className)}>
      <h2 className="text-lg font-semibold tracking-[-0.01em] text-balance">{title}</h2>
      <p className="text-sm opacity-80">{more}</p>
    </div>
  );
}

export const ExampleTag = () => (
  <span className="shrink-0 rounded-md border border-dt-line-strong px-1.5 py-px text-xs font-medium text-dt-ink-2">Example</span>
);

const ASKS: Readonly<Record<Row["asks"], string>> = { every: " · the owner confirms", soon: " · the owner confirms what starts soon", none: "" };

/** Everything about a place but its times. */
export function About({ row }: { row: Row }) {
  const { source } = row;
  return (
    <>
      {row.place !== null ? (
        <p className="text-[13px] text-dt-ink-2">
          {row.place}
          {row.km !== null ? ` · ${distanceOf(row.km)}` : null}
        </p>
      ) : null}
      <p className="text-[13px] text-dt-ink-3">
        {row.kind} · {row.price} · <span className="whitespace-nowrap">{row.minutes} min</span>
        {ASKS[row.asks]}
      </p>
      {source.kind === "elsewhere" ? (
        <p className="flex items-start gap-1 text-[13px] text-dt-ink-2">
          <ArrowUpRight aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span>
            Linked from <strong className="font-medium text-dt-ink">{source.website}</strong>, booked at <strong className="font-medium text-dt-ink">{source.server}</strong>, as of {source.asOf}
          </span>
        </p>
      ) : null}
    </>
  );
}

/** To the page of a place, opened at a time. Another server's page was not checked by this one. */
export function PageLink({ row, free, ...anchor }: { row: Row; free: Free } & Omit<ComponentProps<"a">, "href">) {
  const href = hrefOf(row, free);
  return row.source.kind === "elsewhere" ? <a {...anchor} href={href} rel="nofollow noreferrer" /> : <Link {...anchor} href={href} />;
}

/** The one link of a row, over all of it. It goes to the time it names. */
export const RowLink = ({ row, free }: { row: Row; free: Free }) => (
  <PageLink row={row} free={free} className="font-medium text-dt-ink outline-none after:absolute after:inset-0 after:z-20 [overflow-wrap:anywhere]">
    {row.name}
    <span className="sr-only">
      , free {free.day.label} at {clockOf(free.time.minute)}
    </span>
  </PageLink>
);

export function Nothing({ near, farther, search }: { near: string; farther: number; search: Search }) {
  const { form, ask } = search;
  return (
    <section className="flex flex-col gap-4">
      <div role="status">
        <h2 className="text-lg font-semibold tracking-[-0.01em] text-balance">
          {farther > 0 ? `Nothing free at the nearest places around ${near}` : `Nothing like that within ${form.km} km of ${near}`}
        </h2>
        <p className="mt-1 text-sm opacity-80">
          The search finds places whose owners listed them.{" "}
          <Link href="/dashboard" className="font-medium underline underline-offset-4">
            List yours
          </Link>
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-full text-sm text-dt-ink-2">Search again with</span>
        {widerSearches(form).map(({ label, form: wider }) => (
          <Button key={label} type="button" variant="outline" className="h-11 bg-dt-surface text-dt-ink sm:h-9" onClick={() => ask(wider)}>
            {label}
          </Button>
        ))}
      </div>
    </section>
  );
}
