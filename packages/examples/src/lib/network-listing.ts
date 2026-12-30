import { CompactSign, compactVerify, createLocalJWKSet, type JWK } from "jose";
import { z } from "zod";
import { ALLOWED_SLOT_MINUTES, isKnownTimeZone } from "./bookable-service";
import { collapseDisplayText } from "./display-text";
import { MAX_PLACE_LENGTH, isLatitude, isLongitude, isListingKind, type ListingKind } from "./listings";
import { MAX_BOOKABLE_NAME_LENGTH } from "./public-bookables";
import { askable } from "./public-fetch";

// What one server publishes at /.well-known/tap.json so that other servers' searches can find its
// places. Each listing is signed by itself with a key named in the same document, so whoever passes a
// copy on cannot change it: the owner's server is the only one that can have written it.
//
// A signature says which address wrote this, and no more. Whether the place exists is another question
// (website-links.ts).

export const LISTINGS_PATH = "/.well-known/tap.json";
export const FORMAT = "tap-listings/1";
/** Free times are published this far ahead, and a copy is good for an hour. */
export const FREE_DAYS = 14;
export const GOOD_FOR_MS = 3_600_000;
export const MAX_LISTINGS = 2_000;
/** Also the most slots in them: two weeks of quarter hours, day and night, are 1344. */
export const MAX_FREE_SPANS = 1_500;
export const MAX_DOCUMENT_BYTES = 8_000_000;

const DAY_MS = 86_400_000;
const ALGORITHM = "EdDSA";
const Id = z.string().regex(/^[0-9A-Za-z_-]{1,64}$/);
const At = z.number().int().min(0).max(8.64e15);
/** Words from another server, shown to people and to assistants: one line, no control characters. */
const Words = (max: number) => z.string().max(max * 4).transform(collapseDisplayText).pipe(z.string().min(1).max(max));

const Website = z.string().max(260).transform((raw, ctx) => {
  const url = askable(raw);
  if (url) return `https://${url.hostname}/`;
  ctx.addIssue("not a website");
  return z.NEVER;
});

export const NetworkListing = z.object({
  /** The server it is on, and where it is booked. */
  address: z.string(),
  id: Id,
  /** Written by the owner, as is `place`. */
  name: Words(MAX_BOOKABLE_NAME_LENGTH),
  place: Words(MAX_PLACE_LENGTH),
  kind: z.string().refine(isListingKind).transform((kind): ListingKind => kind),
  lat: z.number().refine(isLatitude),
  lon: z.number().refine(isLongitude),
  timezone: z.string().max(64).refine(isKnownTimeZone),
  slotMinutes: z.number().refine((n) => ALLOWED_SLOT_MINUTES.includes(n)),
  /** The lowest, where tables or seats differ. null is free of charge. */
  priceCents: z.number().int().min(0).max(100_000_000).nullable(),
  pricesDiffer: z.boolean(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  takesRequests: z.boolean(),
  /** The place's own website, whose front page has to link here (website-links.ts). */
  website: Website,
  /** The same for calendars of the same account on that server, and says nothing else about it. */
  owner: Id,
  signedAt: At,
  expires: At,
  /**
   * Free time as [start, end, people], cut where the calendar's slots begin. `people` is the largest
   * party there is room for then, at one table or at several booked together; null without a floor plan.
   */
  free: z.array(z.tuple([At, At, z.number().int().min(1).max(10_000).nullable()]).refine(([start, end]) => start < end)).max(MAX_FREE_SPANS),
});
export type NetworkListing = z.infer<typeof NetworkListing>;

const Key = z.looseObject({ kty: z.literal("OKP"), crv: z.literal("Ed25519"), kid: z.string().max(100), x: z.string().max(100) });
const Document = z.object({
  format: z.literal(FORMAT),
  address: z.string().max(260),
  name: Words(MAX_BOOKABLE_NAME_LENGTH),
  /** Whether assistants can sign in and book at <address>/mcp. */
  assistants: z.boolean(),
  /** Whether only the people who run the server set up calendars on it. If so, a link to its front page speaks for all of them. */
  operatorsOnly: z.boolean(),
  keys: z.object({ keys: z.array(Key).min(1).max(4) }),
  listings: z.array(z.string().max(100_000)).max(MAX_LISTINGS),
});
export type ListingsDocument = z.input<typeof Document>;

export const signListing = (listing: NetworkListing, key: CryptoKey, kid: string): Promise<string> =>
  new CompactSign(new TextEncoder().encode(JSON.stringify(listing))).setProtectedHeader({ alg: ALGORITHM, kid }).sign(key);

/** A listing as another server gets it: what it says, and the signed text it said it in. */
export interface Copy {
  readonly listing: NetworkListing;
  readonly signed: string;
}

export interface ReadDocument {
  readonly address: string;
  readonly name: string;
  readonly assistants: boolean;
  readonly operatorsOnly: boolean;
  readonly copies: readonly Copy[];
  /** Listings that were unreadable, not signed by this server, for another address, or out of date. */
  readonly refused: number;
}

/**
 * The free time in it that lies between now and the end of what is published, or null when that is
 * more than a calendar can have. Every search cuts it into slots, so how much there is of it must not
 * be up to another server: one span until the year 9999 is a few bytes to send and hours of work.
 */
function freeWithin({ free, slotMinutes }: NetworkListing, now: number): NetworkListing["free"] | null {
  const slotMs = slotMinutes * 60_000;
  const until = now + FREE_DAYS * DAY_MS;
  const cut = free.flatMap(([start, end, people]): NetworkListing["free"] => {
    // Whole slots only: the calendar's slots begin where the span does.
    const from = start + Math.max(0, Math.floor((now - start) / slotMs)) * slotMs;
    const to = Math.min(end, until);
    return to - from >= slotMs ? [[from, to, people]] : [];
  });
  const slots = cut.reduce((sum, [start, end]) => sum + Math.floor((end - start) / slotMs), 0);
  // Only spans that lie across each other come to more than this.
  return slots <= MAX_FREE_SPANS ? cut : null;
}

/** What `body`, fetched from `address`, says. Null when it is no such document or speaks for another address. */
export async function readDocument(body: string, address: string, now: number): Promise<ReadDocument | null> {
  const json = ((): unknown => {
    try {
      return JSON.parse(body);
    } catch {
      return null;
    }
  })();
  const parsed = Document.safeParse(json);
  if (!parsed.success || parsed.data.address !== address) return null;
  const { name, assistants, operatorsOnly, keys, listings } = parsed.data;
  const keySet = createLocalJWKSet({ keys: keys.keys satisfies JWK[] });
  const read = await Promise.all(
    listings.map(async (signed): Promise<Copy | null> => {
      // A signature can be good and what it signs no JSON at all: that costs this listing, not the others.
      const said = await compactVerify(signed, keySet, { algorithms: [ALGORITHM] })
        .then((v): unknown => JSON.parse(new TextDecoder().decode(v.payload)))
        .catch(() => null);
      const listing = NetworkListing.safeParse(said);
      if (!listing.success) return null;
      const { data } = listing;
      // A clock a little ahead is common; a listing good until next year would outlive its owner's changes.
      const current = data.address === address && data.expires > now && data.signedAt < now + GOOD_FOR_MS;
      const free = freeWithin(data, now);
      return current && free ? { signed, listing: { ...data, free, expires: Math.min(data.expires, now + GOOD_FOR_MS) } } : null;
    })
  );
  const byId = new Map(read.flatMap((copy) => (copy ? [[copy.listing.id, copy] as const] : [])));
  return { address, name, assistants, operatorsOnly, copies: [...byId.values()], refused: listings.length - byId.size };
}
