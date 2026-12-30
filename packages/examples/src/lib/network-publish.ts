import { createHmac } from "node:crypto";
import { exportJWK, generateKeyPair, importJWK } from "jose";
import type { DeltaT } from "@open-deltat/client";
import { z } from "zod";
import { readJsonFile, writeJsonFile } from "./json-file";
import type { Listing } from "./listings";
import { FORMAT, FREE_DAYS, GOOD_FOR_MS, MAX_FREE_SPANS, MAX_LISTINGS, signListing, type ListingsDocument, type NetworkListing } from "./network-listing";
import { freeAtEach, isPlace, timesBetween, turnoverMs } from "./place-times";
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
const isPublished = (record: BookableRecord): record is Published => record.listing?.website !== undefined;

const idsOf = (record: BookableRecord) => [record.id, ...(record.floor?.items ?? []).map((i) => i.id)];

/** Free time for every calendar, read a few hundred resources at a time. */
async function freeTimeOf(dt: DeltaT, records: readonly BookableRecord[], start: number, end: number): Promise<Record<string, readonly Slot[]>> {
  const ids = records.flatMap(idsOf);
  const parts = Array.from({ length: Math.ceil(ids.length / READ_TOGETHER) }, (_, i) => ids.slice(i * READ_TOGETHER, (i + 1) * READ_TOGETHER));
  const free: Record<string, readonly Slot[]> = {};
  for (const resourceIds of parts) Object.assign(free, await dt.availability.getMany({ resourceIds, start, end }));
  return free;
}

/** At a place with a plan, a time counts as free while any one table is. */
function spansOf(record: BookableRecord, free: Readonly<Record<string, readonly Slot[]>>, now: number, end: number): readonly Slot[] {
  if (!isPlace(record)) return free[record.id] ?? [];
  return freeAtEach(record, timesBetween(record, now, end), record.floor.items.map((i) => i.id), free).filter((time) => time.free.length > 0);
}

export async function listingsDocument(deps: PublishDeps): Promise<ListingsDocument> {
  const { address, key, registry } = deps;
  const now = deps.now();
  const until = now + FREE_DAYS * DAY_MS;
  const records = registry.list().filter(isPublished).slice(0, MAX_LISTINGS);
  const free = await freeTimeOf(deps.dt, records, slotReadStart(now), until + Math.max(0, ...records.map((r) => (isPlace(r) ? turnoverMs(r) : 0))));
  const signer = await importJWK(key, "EdDSA");
  if (!(signer instanceof CryptoKey)) throw new Error("The key for listings is not a key pair.");
  const listings = records.map((record): NetworkListing => {
    const { listing } = record;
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
      people: record.floor ? Math.max(...record.floor.items.map((i) => i.people)) : null,
      takesRequests: record.bookingMode === "request",
      website: listing.website,
      // Keyed, so that nobody can test whether an account they know of is behind it.
      owner: createHmac("sha256", key.d).update(registry.ownerOf(record.id) ?? record.id).digest("base64url").slice(0, 22),
      signedAt: now,
      expires: now + GOOD_FOR_MS,
      free: spansOf(record, free, now, until).slice(0, MAX_FREE_SPANS).map(({ start, end }): [number, number] => [start, end]),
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
