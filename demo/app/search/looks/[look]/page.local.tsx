import { notFound } from "next/navigation";
import Link from "next/link";
import { AmbientBackground } from "@/components/ambient-background";
import { searchPage, SEARCH_METADATA } from "@/components/search/answer";
import { Daylight } from "@/components/search/looks/daylight";
import { OneLine } from "@/components/search/looks/one-line";
import { UntilThen } from "@/components/search/looks/until-then";
import type { AddressParams } from "@/components/search/search-request";

// Three ideas of what time is, for the same search with the same answers. Only on a computer that is
// working on the site: pageExtensions in next.config.ts leaves this file out of every build.

const LOOKS = {
  "one-line": { name: "One day, one line", Look: OneLine },
  daylight: { name: "Daylight", Look: Daylight },
  "until-then": { name: "Until then", Look: UntilThen },
};
const isLook = (name: string): name is keyof typeof LOOKS => Object.hasOwn(LOOKS, name);

export const metadata = SEARCH_METADATA;

export default async function SearchLooksPage({ params, searchParams }: { params: Promise<{ look: string }>; searchParams: Promise<AddressParams> }) {
  const { look } = await params;
  if (!isLook(look)) notFound();
  const { Look } = LOOKS[look];
  return (
    <>
      <AmbientBackground />
      <nav aria-label="Looks" className="flex justify-center gap-4 border-b border-dt-line bg-dt-surface p-2 text-sm">
        {Object.entries(LOOKS).map(([id, { name }]) => (
          <Link key={id} href={`/search/looks/${id}`} aria-current={id === look ? "page" : undefined} className="px-2 py-1 text-dt-ink-2 aria-[current]:font-semibold aria-[current]:text-dt-ink">
            {name}
          </Link>
        ))}
      </nav>
      <Look {...await searchPage(`/search/looks/${look}`, searchParams)} />
    </>
  );
}
