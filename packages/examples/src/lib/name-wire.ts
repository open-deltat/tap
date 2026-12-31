import { CompactSign, compactVerify, importJWK } from "jose";
import { z } from "zod";
import { Price } from "./agreed-price";
import { ALLOWED_SLOT_MINUTES, isKnownTimeZone, PAID_HOLD_TTL_MS } from "./bookable-service";
import { MAX_LONG_ANSWER, MAX_QUESTIONS } from "./booking-questions";
import { BookingRules, CEILINGS } from "./booking-rules";
import { canBeSeen, collapseDisplayText } from "./display-text";
import { isDeltatId } from "./far-id";
import { MAX_FLOOR_ITEMS, readFloorPlan } from "./floor-plan";
import type { WeekHours } from "../examples/builder/schedule";
import { isListingKind, MAX_PLACE_LENGTH, type ListingKind } from "./listings";
import type { NameRefusal } from "./name-registry";
import type { SigningKey } from "./network-publish";
import { MAX_PRICE_CENTS } from "./owned-calendar-service";
import { MAX_BOOKABLE_NAME_LENGTH } from "./public-bookables";

// What delt.at and somebody's own server say to each other over the connection that server opens
// (name-hub.ts and name-link.ts). Either side can be wrong, old or hostile, so each reads every message
// through a schema here, and nothing that is not in a schema gets any further.
//
// An answer is data and words. No field is an address, a picture or markup, so an owner's server has no
// way to put one on a page of ours.

export const NAMES_PATH = "/names";
export const VERSION = 1;
/** The largest is a full day of a place with 300 seats, about 120 KB. */
export const MAX_ANSWER_BYTES = 512_000;
/** The largest books with the longest answer to every question: 20,000 characters, of up to 6 bytes each. */
export const MAX_ASK_BYTES = 150_000;
/** Questions one server has open at a time. */
export const MAX_OPEN_ASKS = 100;
/** delt.at says something at least this often. A server that hears nothing for longer than three of these connects again. */
export const ALIVE_EVERY_MS = 20_000;
export const MAX_SITE_NAME_LENGTH = 80;
export const MAX_PLACES = 200;
export const MAX_MY_BOOKINGS = 200;
/** Free stretches in one answer: 33 on each day of a year, about 360 KB. */
export const MAX_SPANS = 12_000;
const MAX_TURNOVER_MINUTES = 1_440;
const DAY_MS = 86_400_000;

const Id = z.string().refine(isDeltatId);
const At = z.number().int().min(0).max(8.64e15);
/** Words from the other side, shown to people: one line, no control characters, and something to see. */
const Words = (max: number) => z.string().max(max * 4).transform(collapseDisplayText).pipe(z.string().max(max).refine(canBeSeen));
const Currency = z.string().regex(/^[A-Z]{3}$/);
const Cents = z.number().int().min(0).max(MAX_PRICE_CENTS);
const Zone = z.string().max(64).refine(isKnownTimeZone);
const SlotMinutes = z.number().refine((n) => ALLOWED_SLOT_MINUTES.includes(n));

/** Who a guest is on one server, and nowhere else (guestIdFor in name-hub.ts). */
const Guest = z.string().regex(/^[0-9A-Za-z_-]{43}$/);
const span = { start: At, end: At };
const Span = z.tuple([At, At]).refine(([start, end]) => start < end);
/** What whoever books has to fill in. */
const Asked = BookingRules.pick({ email: true, questions: true });
const { mostTogether: MostTogether, cancel: Cancel } = BookingRules.shape;

// Questions

export const Ask = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("alive") }),
  z.object({ kind: z.literal("home") }),
  z.object({ kind: z.literal("calendar"), id: Id }),
  z.object({ kind: z.literal("open"), id: Id }),
  z.object({ kind: z.literal("day"), id: Id, day: z.iso.date() }),
  z.object({ kind: z.literal("hold"), guest: Guest, ids: z.array(Id).min(1).max(CEILINGS.together), ...span }),
  z.object({
    ...{ kind: z.literal("book"), guest: Guest, id: Id, holdId: Id, name: z.string().max(240), email: z.string().max(254).nullable(), seen: Price },
    /** By the question's id. The owner's server checks them against what it asks (checkAnswers). */
    answers: z
      .record(z.string().max(40), z.union([z.string().max(MAX_LONG_ANSWER), z.number(), z.boolean(), z.null()]))
      .refine((all) => Object.keys(all).length <= MAX_QUESTIONS),
  }),
  z.object({ kind: z.literal("release"), id: Id, holdId: Id }),
  z.object({ kind: z.literal("mine"), guest: Guest }),
  z.object({ kind: z.literal("cancel"), guest: Guest, bookingId: Id }),
]);
export type Ask = z.infer<typeof Ask>;
export type AskKind = Ask["kind"];

// Answers

/** What booking here is like for somebody who comes through delt.at. */
export const THROUGH = ["here", "card", "requests", "people"] as const;

const Week = z
  .partialRecord(z.enum(["0", "1", "2", "3", "4", "5", "6"]), z.array(z.object({ start: z.string().max(5), end: z.string().max(5) })).max(42))
  .transform((week): WeekHours => ({ 0: [], 1: [], 2: [], 3: [], 4: [], 5: [], 6: [], ...week }));

const Floor = z.unknown().transform((raw, ctx) => {
  const floor = readFloorPlan(raw);
  const ids = floor?.items.map((i) => i.id) ?? [];
  if (floor && ids.every(isDeltatId) && new Set(ids).size === ids.length && floor.turnoverMinutes <= MAX_TURNOVER_MINUTES) return floor;
  ctx.addIssue("not a floor plan");
  return z.NEVER;
});

const FarCalendar = z.object({
  id: Id,
  /** The table or seat that was asked for, when `id` is the place it stands in. */
  pickedId: Id.nullable(),
  name: Words(MAX_BOOKABLE_NAME_LENGTH),
  slotMinutes: SlotMinutes,
  timezone: Zone,
  priceCents: Cents.nullable(),
  currency: Currency,
  week: Week,
  floor: Floor.nullable(),
  /** Of its booking rules only what a guest has to see. The owner's server goes by all of them. */
  asked: Asked,
  mostTogether: MostTogether,
  through: z.enum(THROUGH),
});
export type FarCalendar = z.infer<typeof FarCalendar>;

const Place = z.object({
  id: Id,
  name: Words(MAX_BOOKABLE_NAME_LENGTH),
  place: Words(MAX_PLACE_LENGTH).nullable(),
  /** Null too for a kind that only a newer version knows. */
  kind: z.string().max(60).nullable().transform((kind): ListingKind | null => (isListingKind(kind) ? kind : null)),
  slotMinutes: SlotMinutes,
  priceCents: Cents.nullable(),
  currency: Currency,
});
export type Place = z.infer<typeof Place>;

const Booking = z.object({
  id: Id,
  calendarId: Id,
  calendarName: Words(400),
  timezone: Zone,
  ...span,
  started: z.boolean(),
  canCancel: z.boolean(),
  cancel: Cancel,
  /** Shown as what comes back when it is cancelled. */
  paid: z.object({ amountCents: z.number().int().min(0).max(MAX_PRICE_CENTS * CEILINGS.together), currency: Currency }).nullable(),
});

/** A sentence for the person who asked. */
const Refused = z.object({ ok: z.literal(false), error: Words(300) });
const orRefused = <T extends z.ZodType>(value: T) => z.discriminatedUnion("ok", [z.object({ ok: z.literal(true), value }), Refused]);

/** What one server is asked and what it may answer. */
export const ANSWERS = {
  alive: z.null(),
  home: z.object({ site: Words(MAX_SITE_NAME_LENGTH), places: z.array(Place).max(MAX_PLACES) }),
  /** Null when there is no such calendar. */
  calendar: FarCalendar.nullable(),
  open: z.object({
    turnoverMinutes: z.number().int().min(0).max(MAX_TURNOVER_MINUTES),
    spans: z.array(Span).max(MAX_SPANS),
    opening: z.object({ from: At, until: At, full: z.array(z.iso.date()).max(CEILINGS.daysAhead + 2) }),
  }),
  /** `free` counts into `ids`, because the ids of 300 seats at every time of a day would be a megabyte. */
  day: z.object({
    ids: z.array(Id).max(MAX_FLOOR_ITEMS),
    times: z.array(z.object({ ...span, free: z.array(z.number().int().min(0).max(MAX_FLOOR_ITEMS)).max(MAX_FLOOR_ITEMS) })).max(100),
  }),
  /** How long it is held and not until when: the two clocks need not agree. */
  hold: orRefused(z.object({ holdId: Id, forMs: z.number().int().min(1).max(PAID_HOLD_TTL_MS), cancel: Cancel })),
  book: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("booked"), bookingId: Id, calendarUid: z.string().regex(/^[0-9A-Za-z_-]{1,64}@deltat$/), title: Words(400) }),
    z.object({ kind: z.literal("costs_more"), price: Price }),
    /** Certainly not booked. The rest is as in Refusal (booking-rules.ts). */
    z.object({
      ...{ kind: z.literal("refused"), error: Words(300), asked: Asked.optional(), isLost: z.literal(true).optional() },
      fields: z.record(z.string().max(40), Words(300)).optional(),
    }),
    /** Nobody knows, the owner's server included. */
    z.object({ kind: z.literal("unclear") }),
  ]),
  release: z.null(),
  mine: orRefused(z.array(Booking).max(MAX_MY_BOOKINGS)),
  cancel: orRefused(z.null()),
} as const satisfies Record<AskKind, z.ZodType>;
/** As the owner's server writes it. */
export type AnswerTo<K extends AskKind> = z.input<(typeof ANSWERS)[K]>;
export type AnyAnswer = { readonly [K in AskKind]: AnswerTo<K> }[AskKind];
/** As delt.at has read it. */
export type Read<K extends AskKind> = z.output<(typeof ANSWERS)[K]>;

type AskOf<K extends AskKind> = Extract<Ask, { kind: K }>;
/** As far as any calendar opens, the end of a time that starts then, and a clock that is wrong. */
const FURTHEST_MS = (CEILINGS.daysAhead + 3) * DAY_MS;
const near = (now: number, ...times: readonly number[]) => times.every((t) => Math.abs(t - now) <= FURTHEST_MS);
/** Free time is read from two days back (slotReadStart). The third is for a clock that is wrong. */
const OPEN_SINCE_MS = 3 * DAY_MS;

/**
 * Beyond its shape, whether an answer can be one to this question. The guest's browser cuts all free
 * time into slots, so it has to be in order and never twice: then it is at most the time there is.
 */
const FITS: { readonly [K in AskKind]?: (ask: AskOf<K>, answer: Read<K>, now: number) => boolean } = {
  calendar: ({ id }, found) =>
    found === null || (found.pickedId === null ? found.id === id : found.pickedId === id && (found.floor?.items ?? []).some((i) => i.id === id)),
  open: (_, { spans }, now) => spans.every(([start, end], i) => start >= (spans[i - 1]?.[1] ?? now - OPEN_SINCE_MS) && near(now, end)),
  day: (_, { ids, times }, now) => times.every((t) => t.start < t.end && near(now, t.start, t.end) && t.free.every((i) => i < ids.length)),
};

/** The answer as it can be used, or undefined when it is none. */
export function readAnswer<A extends Ask>(ask: A, raw: unknown, now: number): Read<A["kind"]> | undefined {
  const parsed = ANSWERS[ask.kind].safeParse(raw);
  if (!parsed.success) return undefined;
  // The question's kind picks the schema, the check and the type of the answer, all from the same key.
  const fits = FITS[ask.kind] as ((ask: Ask, answer: unknown, now: number) => boolean) | undefined;
  return (fits?.(ask, parsed.data, now) ?? true) ? (parsed.data as Read<A["kind"]>) : undefined;
}

// Messages

const v = z.literal(VERSION);
/** From delt.at. */
export const FromSite = z.discriminatedUnion("type", [
  /** First on every connection: sign this. */
  z.object({ v, type: z.literal("prove"), nonce: z.string().max(100) }),
  /** The name is yours, and guests find you here. Said again when either changes. */
  z.object({ v, type: z.literal("open"), name: z.string().max(100), address: z.url({ protocol: /^https?$/ }).max(300) }),
  z.object({ v, type: z.literal("refused"), why: z.string().max(40) }),
  z.object({ v, type: z.literal("ask"), id: z.number().int(), ask: Ask }),
]);
export type FromSite = z.infer<typeof FromSite>;

/**
 * The 32 bytes of a key, written the one way they are compared and kept. Text can say the same bytes in
 * four ways, and each would be somebody else with a name of their own.
 */
const Key = z.string().max(43).refine((key) => {
  const bytes = Buffer.from(key, "base64url");
  return bytes.length === 32 && bytes.toString("base64url") === key;
});

/** From an owner's server. */
export const FromServer = z.discriminatedUnion("type", [
  z.object({ v, type: z.literal("claim"), key: Key, proof: z.string().max(2_000) }),
  z.object({ v, type: z.literal("answer"), id: z.number().int(), answer: z.unknown() }),
  /** It could not answer: too much to do, or something broke. */
  z.object({ v, type: z.literal("failed"), id: z.number().int() }),
]);
export type FromServer = z.input<typeof FromServer>;

/** Beside the reasons a name is refused, why a connection is. */
export const REFUSED_LINE = {
  proof: "The signature is not good. Is the clock or the key file of this server damaged?",
  version: "This server speaks an older or newer language than delt.at. Run ./update.sh.",
  in_use: "Another server with the same key is connected. Only one can have the name: switch the other one off.",
  crowded: "Too many servers are connected from this address, or in all. It will try again.",
  not_given: "delt.at does not give out names yet.",
} as const;
export type LineRefusal = keyof typeof REFUSED_LINE | NameRefusal;

export const readJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** The version a message says it has, whatever else is in it. */
export const versionOf = (message: unknown): unknown => (typeof message === "object" && message !== null && "v" in message ? message.v : undefined);

// The proof

/**
 * What a server signs. `at` is the address it called, so nobody who is called can pass the signature on
 * to delt.at as their own; `nonce` is good for one connection. `for` keeps it apart from everything else
 * the same key signs (network-listing.ts).
 */
const Proof = z.strictObject({
  for: z.literal("tap-name"),
  at: z.string(),
  nonce: z.string(),
  /** `serve`: be asked for guests. The name counts only for a key that has none. `change`: have this name from now on. */
  want: z.enum(["serve", "change"]),
  name: z.string().max(100),
});
export type Proof = z.infer<typeof Proof>;
const PROOF_TYPE = "tap-name+jws";

export async function signProof(key: SigningKey, proof: Omit<Proof, "for">): Promise<string> {
  const said: Proof = { for: "tap-name", ...proof };
  return new CompactSign(new TextEncoder().encode(JSON.stringify(said))).setProtectedHeader({ alg: "EdDSA", typ: PROOF_TYPE }).sign(await importJWK(key, "EdDSA"));
}

/** What the holder of this key signed, or null. */
export async function readProof(proof: string, x: string): Promise<Proof | null> {
  try {
    const { payload, protectedHeader } = await compactVerify(proof, await importJWK({ kty: "OKP", crv: "Ed25519", x }, "EdDSA"), { algorithms: ["EdDSA"] });
    return protectedHeader.typ === PROOF_TYPE ? (Proof.safeParse(readJson(new TextDecoder().decode(payload))).data ?? null) : null;
  } catch {
    return null;
  }
}
