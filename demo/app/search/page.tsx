import { AmbientBackground } from "@/components/ambient-background";
import { searchPage, SEARCH_METADATA } from "@/components/search/answer";
import { UntilThen } from "@/components/search/looks/until-then";
import type { AddressParams } from "@/components/search/search-request";

export const metadata = SEARCH_METADATA;

export default async function SearchPage({ searchParams }: { searchParams: Promise<AddressParams> }) {
  return (
    <>
      <AmbientBackground />
      <UntilThen {...await searchPage("/search", searchParams)} />
    </>
  );
}
