import { exampleHit } from "@open-deltat/examples/lib/examples-live";
import type { BookableRecord } from "@open-deltat/examples/lib/public-bookables";
import { rowHere } from "@/components/search/answer";
import { OneOffer } from "@/components/search/looks/until-then";

/** What takes the place of the listing form on an example, which is never in search. */
export async function ExampleInSearch({ record }: { record: BookableRecord }) {
  const hit = await exampleHit(record);
  if (!hit) return <p className="text-sm">Not at all right now: nothing is free in the next three days.</p>;
  return (
    <div className="max-w-xl rounded-3xl border border-dt-line bg-dt-surface px-5 text-dt-ink shadow-dt-surface [&_li]:border-t-0">
      <OneOffer row={rowHere(hit, null)} now={Date.now()} />
    </div>
  );
}
