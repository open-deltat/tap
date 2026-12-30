"use client";

import { useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@open-deltat/examples/components/ui/button";
import { Input } from "@open-deltat/examples/components/ui/input";
import { Label } from "@open-deltat/examples/components/ui/label";
import { listCalendarInSearch, removeCalendarFromSearch } from "@open-deltat/examples/actions/my-bookables";
import { MAX_PLACE_LENGTH, POSITION_DECIMALS, type Listing } from "@open-deltat/examples/lib/listings";
import { placeLabel } from "@open-deltat/examples/lib/places";
import { KindOptions, PlaceField, Select } from "@/components/search/fields";

// Whether search may find this calendar. Off until its owner fills this in: a calendar's link is
// private to whoever has it, and listing it is what makes it findable by anyone.
export function SearchListing({ id, listing, open }: { id: string; listing: Listing | null; /** False until its owner switches over from an old calendar. Search leaves it out until then. */ open: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();

  const run = (change: () => Promise<{ ok: true } | { ok: false; error: string }>, done: string) =>
    start(async () => {
      const result = await change().catch(() => ({ ok: false, error: "We could not reach the server. Try again." }) as const);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(done);
      start(() => router.refresh());
    });

  const save = (data: FormData) => {
    const text = (name: string) => String(data.get(name) ?? "");
    run(() => listCalendarInSearch(id, { kind: text("kind"), place: text("place"), where: text("where"), website: text("website") }), open ? "Search now finds this calendar." : "Saved. Search finds this calendar once you have switched over.");
  };
  const shown = "see its name, price, free times and the details below";

  return (
    <form
      onSubmit={(e) => {
        // Not a form action: React would empty the fields after a refusal.
        e.preventDefault();
        save(new FormData(e.currentTarget));
      }}
      className="flex max-w-xl flex-col gap-4"
    >
      <p className="text-muted-foreground text-xs">
        {listing && open
          ? `Anyone can find this calendar and ${shown}.`
          : listing
            ? `Not in search yet. Once you have switched over from your old calendar, anyone can find this one and ${shown}.`
            : `Not in search. Once listed, anyone can find this calendar and ${shown}${open ? "" : ", but not before you have switched over from your old one"}.`}{" "}
        <Link href="/search" className="underline underline-offset-4">
          Open search
        </Link>
      </p>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="listing-kind">What it is</Label>
        <Select id="listing-kind" name="kind" required defaultValue={listing?.kind ?? ""}>
          <option value="" disabled>
            Pick one
          </option>
          <KindOptions />
        </Select>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="listing-place">Place, as people read it</Label>
        <Input
          id="listing-place"
          name="place"
          required
          maxLength={MAX_PLACE_LENGTH}
          placeholder="Court 1, Sporthalle Süd, Cologne"
          defaultValue={listing?.place ?? ""}
          className="h-11 sm:h-9"
        />
      </div>
      <PlaceField id="listing-where" name="where" label="City or coordinates" initial={listing ? placeLabel(listing) : ""} decimals={POSITION_DECIMALS} />
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="listing-website">Its website, to be found on other sites too</Label>
        <Input
          id="listing-website"
          name="website"
          inputMode="url"
          autoCapitalize="none"
          maxLength={260}
          placeholder="tennisclub.de"
          defaultValue={listing?.website ? new URL(listing.website).host : ""}
          aria-describedby="listing-website-help"
          className="h-11 sm:h-9"
        />
        <p id="listing-website-help" className="text-sm text-dt-ink-3">
          Leave it empty to stay on this site only. Other sites show this calendar once the front page of that website links to its booking page.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="h-11 sm:h-9" disabled={pending}>
          {pending ? <Loader2 className="animate-spin" /> : null}
          {listing ? "Save changes" : "List in search"}
        </Button>
        {listing ? (
          <Button
            type="button"
            variant="outline"
            className="h-11 sm:h-9"
            disabled={pending}
            onClick={() => run(() => removeCalendarFromSearch(id), "Search no longer finds this calendar.")}
          >
            Take out of search
          </Button>
        ) : null}
      </div>
    </form>
  );
}
