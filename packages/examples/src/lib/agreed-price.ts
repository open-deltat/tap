import { z } from "zod";
import type { OpenHolds } from "./open-holds";
import type { BookableRegistry } from "./public-bookables";

// An owner can raise a price while somebody types their name. What is booked costs what that person
// saw, or less; anything else needs another yes, on the page as with an assistant.

/** What the person was shown, for all of it together. */
export const Price = z.object({ amountCents: z.number().int().min(0), currency: z.string().max(8) });
export type Price = Readonly<z.infer<typeof Price>>;

/** What these cost together now. */
export function priceNow(registry: Pick<BookableRegistry, "get">, ids: readonly string[]): Price {
  const records = ids.flatMap((id) => registry.get(id) ?? []);
  return { amountCents: records.reduce((sum, r) => sum + (r.priceCents ?? 0), 0), currency: records[0]?.currency ?? "" };
}

export const costsMore = (now: Price, agreed: Price): boolean =>
  now.amountCents > 0 && (now.currency !== agreed.currency || now.amountCents > agreed.amountCents);

/** The price now, when whoever holds this has to be asked about it first. Null when it can be booked as agreed. */
export function priceToAsk(deps: { registry: Pick<BookableRegistry, "get">; openHolds: Pick<OpenHolds, "get"> }, holdId: string, agreed: Price): Price | null {
  const hold = deps.openHolds.get(holdId);
  if (!hold) return null;
  const now = priceNow(deps.registry, [hold, ...hold.more].map((h) => h.calendarId));
  return costsMore(now, agreed) ? now : null;
}
