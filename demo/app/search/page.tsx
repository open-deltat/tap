import type { Metadata } from "next";
import { Suspense } from "react";
import { AmbientBackground } from "@/components/ambient-background";
import { SearchForm } from "@/components/search/search-form";
import { askFrom, readForm, type AddressParams } from "@/components/search/search-request";
import { SearchResults, SearchResultsLoading } from "@/components/search/search-results";

// Results are names and places other people wrote, so this page stays out of search engines for the
// same reason the calendars' own pages do.
export const metadata: Metadata = {
  title: "Search calendars",
  robots: { index: false, follow: false },
};

export default async function SearchPage({ searchParams }: { searchParams: Promise<AddressParams> }) {
  const form = readForm(await searchParams);
  const ask = askFrom(form);
  // Keyed by the search, so Back shows the fields that go with the results it shows.
  const key = JSON.stringify(form);
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 py-12 sm:px-6">
      <AmbientBackground />
      <h1 className="text-balance text-[1.75rem] font-semibold tracking-[-0.02em] text-dt-ink">Find a free time</h1>
      <SearchForm key={`form ${key}`} initial={form} />
      {ask.state === "unclear" ? (
        <p role="alert" className="text-dt-ink-2">
          {ask.error}
        </p>
      ) : null}
      {ask.state === "asked" ? (
        <Suspense key={`results ${key}`} fallback={<SearchResultsLoading />}>
          <SearchResults form={form} near={ask.near} query={ask.query} />
        </Suspense>
      ) : null}
    </main>
  );
}
