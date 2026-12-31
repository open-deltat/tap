import { createHmac } from "node:crypto";
import { exportJWK, generateKeyPair, importJWK } from "jose";
import type { DeltaT } from "@open-deltat/client";
import { z } from "zod";
import { withFullDays, withOpenings } from "./booking-limits";
import { booksAtOnceFrom, isOpenAt, type Opening } from "./booking-rules";
import { readJsonFile, writeJsonFile } from "./json-file";
import { mostTogetherAt } from "./floor-plan";
import { largestParty } from "./party";
import type { Listing } from "./listings";
import { FORMAT, FREE_DAYS, GOOD_FOR_MS, MAX_FREE_SPANS, MAX_LISTINGS, signListing, type ListingsDocument, type NetworkListing } from "./network-listing";
import { freeTime, type Shape } from "./free-time";
import { joined } from "./offered-times";
import { itemsOf } from "./people-list";
import { isPlace, placeTimes, shapesOf, timesOf } from "./place-times";
import type { BookableRecord, BookableRegistry } from "./public-bookables";
import { slotReadStart, type Slot } from "./slots";

// This server's own listings, for other servers' searches. Only calendars whose owner put them in
// search here and named the place's website: that is their yes to being shown elsewhere.

const DAY_MS = 86_400_000;
const READ_TOGETHER = 300;

const SigningKey = z.object({ kty: z.literal("OKP"), crv: z.literal("Ed25519"), kid: z.string(), x: z.string(), d: z.string() });
export type SigningKey = z.infer<typeof SigningKey>;

/** Made when first needed, and kept: it says that today's listings and yesterday's come from the same server. */
export async function openSigningKey(path: string): Promise<SigningKey> {
  const stored = readJsonFile(path, SigningKey.nullable(), null);
  if (stored) return stored;
  const { privateKey } = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  const key = SigningKey.parse({ ...(await exportJWK(privateKey)), kid: crypto.randomUUID() });
  writeJsonFile(path, key);
  return key;
}

export interface PublishDeps {
  readonly dt: DeltaT;
  readonly registry: Pick<BookableRegistry, "list" | "ownerOf">;
  readonly key: SigningKey;
  readonly address: string;
  readonly name: string;
  /** Whether people and their assistants can sign in here. */
  readonly assistants: boolean;
  /** Whether only its operators set up calendars here (maySetUpCalendars in accounts-live.ts). */
  readonly operatorsOnly: boolean;
  readonly now: () => number;
}

type Published = BookableRecord & { readonly listing: Listing & { readonly website: string } };
const isPublished = (record: BookableRecord): record is Published => record.listing?.website !== undefined && !record.notOpenYet && !record.rulesUnread;

const tablesOf = (record: BookableRecord) => (record.floor?.items ?? []).map((i) => i.id);

/** `of` for every one of `all`, a few hundred at a time. */
async function inParts<T, R>(all: readonly T[], of: (part: T[]) => Promise<R>): Promise<R[]> {
  const done: R[] = [];
  for (let i = 0; i < all.length; i += READ_TOGETHER) done.push(await of(all.slice(i, i + READ_TOGETHER)));
  return done;
}

/**
 * When a time has to begin so that a copy of the listing is still right about it an hour from now. What
 * the owner approves is left out, unless that is all there is.
 */
function published(record: BookableRecord, opening: Opening, asksForAll: boolean, now: number): Opening {
  const { noticeMinutes } = record.rules;
  const notice = noticeMinutes > 0 ? now + GOOD_FOR_MS + noticeMinutes * 60_000 : opening.from;
  return { ...opening, from: Math.max(opening.from, notice, asksForAll ? -Infinity : booksAtOnceFrom(record, now) + GOOD_FOR_MS) };
}

/**
 * The times it offers that are free, as spans to cut where they begin: times that touch are one. At a
 * place with a plan, a time counts as free while any one table is, and only times with room for equally
 * many people are one.
 */
function spansOf(record: BookableRecord, shapes: readonly Shape[], free: Readonly<Record<string, readonly Slot[]>>, span: Slot, isOpen: (start: number) => boolean): NetworkListing["free"] {
  if (!isPlace(record)) return joined(timesOf(record, shapes, free, span).filter((t) => isOpen(t.start))).map(({ start, end }) => [start, end, null]);
  const items = itemsOf(record.floor);
  const most = mostTogetherAt(record);
  const times = placeTimes(record, tablesOf(record), free, span).filter((t) => isOpen(t.start));
  const byRoom = Map.groupBy(times, (time) => largestParty(items.filter((i) => time.free.includes(i.id)), most));
  return [...byRoom]
    .flatMap(([people, same]) => (people > 0 ? joined(same).map(({ start, end }): NetworkListing["free"][number] => [start, end, people]) : []))
    .sort(([a], [b]) => a - b);
}

export async function listingsDocument(deps: PublishDeps): Promise<ListingsDocument> {
  const { address, key, registry } = deps;
  const now = deps.now();
  const until = now + FREE_DAYS * DAY_MS;
  const readable = withOpenings(registry.list().filter(isPublished).slice(0, MAX_LISTINGS), (record) => record, now);
  const records = readable.map(({ one }) => one);
  const shapes = (await inParts(records, (part) => Promise.all(part.map((r) => shapesOf(deps.dt, r, tablesOf(r)))))).flat(2);
  const free: Record<string, Slot[]> = Object.assign({}, ...(await inParts(shapes, (part) => freeTime(deps.dt, part, { start: slotReadStart(now), end: until }, now))));
  const open = (
    await inParts(readable, (part) => Promise.all(part.map(async ({ one, opening }) => ({ record: one, bookable: await withFullDays(deps.dt, one, opening, { start: now, end: until }) }))))
  ).flat();
  const signer = await importJWK(key, "EdDSA");
  if (!(signer instanceof CryptoKey)) throw new Error("The key for listings is not a key pair.");
  const listings = open.map(({ record, bookable }): NetworkListing => {
    const { listing } = record;
    const asksForAll = booksAtOnceFrom(record, now) >= until;
    const opening = published(record, bookable, asksForAll, now);
    const prices = record.floor ? record.floor.items.map((i) => i.priceCents ?? record.priceCents ?? 0) : [record.priceCents ?? 0];
    const lowest = Math.min(...prices);
    return {
      address,
      id: record.id,
      name: record.name,
      place: listing.place,
      kind: listing.kind,
      lat: listing.lat,
      lon: listing.lon,
      timezone: record.timezone,
      slotMinutes: record.slotMinutes,
      priceCents: lowest || null,
      pricesDiffer: prices.some((p) => p !== lowest),
      currency: record.currency,
      takesRequests: asksForAll,
      website: listing.website,
      // Keyed, so that nobody can test whether an account they know of is behind it.
      owner: createHmac("sha256", key.d).update(registry.ownerOf(record.id) ?? record.id).digest("base64url").slice(0, 22),
      signedAt: now,
      expires: now + GOOD_FOR_MS,
      free: spansOf(record, shapes, free, { start: now, end: until }, isOpenAt(opening, record.timezone)).slice(0, MAX_FREE_SPANS),
    };
  });
  const { kty, crv, kid, x } = key;
  return {
    format: FORMAT,
    address,
    name: deps.name,
    assistants: deps.assistants,
    operatorsOnly: deps.operatorsOnly,
    keys: { keys: [{ kty, crv, kid, x }] },
    listings: await Promise.all(listings.map((l) => signListing(l, signer, kid))),
  };
}
