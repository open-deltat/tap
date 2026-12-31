import { hashManageKey, mintManageKey, verifyManageKey } from "./manage-key";
import { requireDisplayText } from "./display-text";
import type { WeekHours } from "../examples/builder/schedule";
import { DEFAULT_RULES, isBookingMode, readRules, type BookingMode, type BookingRules } from "./booking-rules";
import { DEFAULT_DISPLAY, isDisplay, type Display } from "./calendar-displays";
import type { Entry } from "./database";
import { readFloorPlan } from "./floor-plan";
import { geoGrid, type LatLon } from "./geo-grid";
import { Handover, type HandedOver, type HandoverStep } from "./handover";
import { isListing, type Listing } from "./listings";
import { listFile } from "./move-files";
import { weekOf } from "./own-hours";
import { readPeopleList, type Plan } from "./people-list";
import { sharedRows } from "./shared-rows";
import { LIMITS } from "./site-limits";

// The registry of bookables strangers created on the live site. deltat owns the timeline; this owns
// the two things deltat must never learn (NOT-02): who may edit a bookable, and the presentation
// settings around it. All of it is in memory too, for the one process there is: that is the honest
// limit of this tier today.

export const MAX_BOOKABLE_NAME_LENGTH = 60;

/** Ceiling on the whole public tenant, so a caller who outlasts the rate limiter still cannot fill the disk. */
export const MAX_PUBLIC_BOOKABLES = LIMITS.calendars;

export interface BookableRecord {
  readonly id: string;
  readonly name: string;
  readonly slotMinutes: number;
  readonly timezone: string;
  readonly createdAt: number;
  /** Price per slot in minor units (cents). null means free. Display metadata; deltat never sees it. */
  readonly priceCents: number | null;
  /** ISO 4217, e.g. "EUR". Only meaningful when priceCents is set. */
  readonly currency: string;
  /**
   * The weekly open-hours shape the owner set, the editor's source of truth. deltat holds the
   * expanded rules; this holds the compact form so the editor can round-trip without reconstructing
   * a week from thousands of expanded segments. Empty for a calendar with no availability yet.
   */
  readonly week: WeekHours;
  /**
   * Whether booking requires a signed-in visitor. The schedule is always public to read; this gates
   * only the write. Defaults ON: it makes every booking attributable to a real account (so a
   * no-show can be followed up) and is the platform's main organic sign-up path.
   */
  readonly requireLoginToBook: boolean;
  /** Whether the owner approves what is booked: never, always, or only what starts soon (booking-rules.ts). */
  readonly bookingMode: BookingMode;
  /** How many, how far ahead, until when, and what people are asked. */
  readonly rules: BookingRules;
  /** Some of them could not be read, so only the owner books (booking-rules.ts Ruled). */
  readonly rulesUnread: boolean;
  /** How its public booking page looks (calendar-displays.ts). */
  readonly display: Display;
  /** What and where it is, once its owner lets search find it. null: only people with its link do. */
  readonly listing: Listing | null;
  /** Its owner put it on the page of their short name, where anybody can see it (under-name.ts). One in search is there anyway. */
  readonly underName: boolean;
  /** What people pick from: tables or seats as they stand in the room, or a list of people or rooms. null: the calendar itself is what they book. */
  readonly floor: Plan | null;
  /**
   * Set on the record of one table, seat, person or room: the calendar whose plan it is on. Such a
   * record is never stored. It is the calendar's own rules under the item's id, name, price and hours,
   * so whatever holds, books or pays by an id works for a table as it does for a calendar.
   */
  readonly partOf: string | null;
  /**
   * Set while a calendar brought over from elsewhere (lib/import) or made for somebody else
   * (handover-service.ts) is not yet the one people book on. It has no open hours in deltat then, and every hold on it is given back (closing.ts).
   */
  readonly notOpenYet: NotOpenYet | null;
  /**
   * Part of the made-up business its owner looks around in (example-service.ts). It works like any
   * other calendar, for its owner only, and never reaches search, an inbox or a card.
   */
  readonly example: boolean;
}

/** It exists only for its owner: its name and its hours are nobody else's business. */
export const isOwnersOnly = ({ notOpenYet, example }: Pick<BookableRecord, "notOpenYet" | "example">): boolean => notOpenYet !== null || example;

export type NotOpenYet =
  /** Its bookings are still being copied. One that stays like this was cut off, and is removed (lib/import). */
  | "loading"
  /** Its old calendar takes the bookings until the owner switches over. */
  | "old calendar"
  /** It was made for somebody else, and opens when they have it and say so. */
  | "prepared";

/** What cannot be read keeps the calendar closed: opening it by mistake sells times that are taken. */
function readNotOpenYet(stored: unknown): NotOpenYet | null {
  if (stored === undefined || stored === null) return null;
  return stored === "loading" || stored === "prepared" ? stored : "old calendar";
}

/** Everything of this calendar that deltat can have bookings on: itself, and what is on its plan. */
export const resourceIdsOf = (record: BookableRecord): string[] => [record.id, ...(record.floor?.items ?? []).map((i) => i.id)];

/** What several of these are called together: "Trattoria, Table 4, Table 5". The place is named once. */
export function nameTogether(registry: Pick<BookableRegistry, "get">, ids: readonly string[]): string {
  const names = ids.flatMap((id) => {
    const record = registry.get(id);
    const place = record?.partOf ? registry.get(record.partOf) : undefined;
    const item = place?.floor?.items.find((i) => i.id === id);
    if (place && item) return [place.name, item.name];
    return record ? [record.name] : [];
  });
  return [...new Set(names)].join(", ");
}

// At rest the presentation fields are optional so records written before they existed still load;
// toPublic fills the defaults, so callers always see a complete BookableRecord.
interface StoredRecord
  extends Omit<BookableRecord, "priceCents" | "currency" | "week" | "requireLoginToBook" | "bookingMode" | "rules" | "rulesUnread" | "display" | "listing" | "underName" | "floor" | "partOf" | "notOpenYet" | "example"> {
  readonly keyHash: string;
  /**
   * The signed-in principal that created this bookable (`iss#sub`), absent for bookables created
   * through the anonymous secret-link flow. Ownership metadata like the keyHash: it never renders
   * publicly and deltat never learns it (NOT-02).
   */
  readonly owner?: string;
  readonly priceCents?: number | null;
  readonly currency?: string;
  readonly week?: WeekHours;
  readonly requireLoginToBook?: boolean;
  readonly bookingMode?: BookingMode;
  /**
   * Set beside `bookingMode: "request"` for a calendar whose owner approves only what starts soon. An
   * older version drops a record with a mode it does not know. This way it reads one it does know, and
   * nothing is booked there without the owner.
   */
  readonly asksOnlySoon?: boolean;
  /** Checked once, on load. Absent until the owner changes one. */
  readonly rules?: BookingRules;
  /** The rules as they stand in the file, where some of them cannot be read. They stay there until the owner saves new ones. */
  readonly unreadRules?: unknown;
  /**
   * Unchecked on load, on purpose: a record written before views existed has none, and one written by
   * a newer version may name a view this one does not know. Both read as the default (toPublic)
   * rather than failing the shape check, which would drop the whole calendar.
   */
  readonly display?: unknown;
  /** Unchecked on load for the same reason; one this version cannot read leaves the calendar unlisted. */
  readonly listing?: unknown;
  readonly underName?: unknown;
  /** Read by readNotOpenYet, which never takes something odd for "open". */
  readonly notOpenYet?: unknown;
  /** Unchecked on load. Whatever is there makes it an example, which keeps it private. */
  readonly example?: unknown;
  /** Read by handedOver. A link this version cannot read does not work. */
  readonly handover?: unknown;
  /** Checked once, on load. */
  readonly floor?: Plan;
  /**
   * The revision of the plan that was taken away last. The next plan counts on from it, or a drawing
   * made from the old one would pass for one made from the new.
   */
  readonly removedFloorRevision?: number;
}

export interface ListedNear {
  readonly record: BookableRecord;
  readonly listing: Listing;
  readonly km: number;
}

export interface BookableRegistry {
  /** Mint ownership for an already-created deltat resource. The raw key is returned once and never stored. */
  register(input: {
    id: string;
    name: string;
    slotMinutes: number;
    timezone: string;
    owner?: string;
    priceCents?: number | null;
    currency?: string;
    week?: WeekHours;
    bookingMode?: BookingMode;
    rules?: BookingRules;
    display?: Display;
    notOpenYet?: NotOpenYet;
    example?: boolean;
  }): { record: BookableRecord; manageKey: string };
  /** A calendar, or one table or seat on a calendar's plan (`partOf`). */
  get(id: string): BookableRecord | undefined;
  /** Every calendar, for jobs that keep all of them current (the open-hours roll-forward). */
  list(): BookableRecord[];
  /** Every bookable a signed-in principal created, newest first. */
  listOwned(owner: string): BookableRecord[];
  /** The calendars their owners listed for search within `km` of a point, nearest first, without those nobody can book on yet. */
  listedNear(center: LatLon, km: number): ListedNear[];
  /** The calendar if this principal owns it, otherwise undefined. A table or seat is managed through its calendar. */
  authorizeOwner(id: string, owner: string): BookableRecord | undefined;
  /** Whose calendar or table it is, for paying them. Never sent to a client. Undefined for the old anonymous ones. */
  ownerOf(id: string): string | undefined;
  /** Owner-gated update of the presentation fields. Returns the updated record, or undefined if not owned. */
  updateOwned(
    id: string,
    owner: string,
    patch: {
      name?: string;
      slotMinutes?: number;
      priceCents?: number | null;
      currency?: string;
      week?: WeekHours;
      requireLoginToBook?: boolean;
      bookingMode?: BookingMode;
      rules?: BookingRules;
      display?: Display;
      /** null takes the calendar out of search and deletes its place. */
      listing?: Listing | null;
      underName?: boolean;
      /** null goes back to booking the calendar itself. */
      floor?: Plan | null;
      /** null opens it. */
      notOpenYet?: NotOpenYet | null;
    }
  ): BookableRecord | undefined;
  /** The number the calendar's next plan gets. No two plans of one calendar have the same, also after one was taken away. */
  nextFloorRevision(id: string): number;
  /** How many tables and seats are on plans: this owner's own, and everybody's with those of examples. */
  floorItems(owner: string): { owned: number; all: number };
  /** How far handing a calendar over has got (handover-service.ts). Never sent to a client. Undefined for one without an owner. */
  handedOver(id: string): HandedOver | undefined;
  /** The calendar that a link with this code was made for, while it is offered or once it was taken with it. */
  byClaimCode(code: string): HandedOver | undefined;
  /**
   * Take one step in handing a calendar over, in the one write that changes its owner. `step` decides
   * from how it stands at that moment, also when another process is at it, and null changes nothing.
   * What it changes in other stores of the same database is done with it, or none of it.
   */
  handOver(id: string, step: (now: HandedOver) => HandoverStep | null): BookableRecord | null;
  /** Owner-gated removal from the registry. deltat resource deletion is the caller's job. */
  unregisterOwned(id: string, owner: string): boolean;
  /** The record if this key owns it, otherwise undefined. The single authorization point. */
  authorize(id: string, key: string): BookableRecord | undefined;
  rename(id: string, key: string, name: string): BookableRecord | undefined;
  unregister(id: string, key: string): boolean;
  count(): number;
}

/** The bookable's public label, under the same rules as every other stranger-supplied string. */
export function normalizeBookableName(raw: string): string {
  return requireDisplayText(raw, { field: "bookable name", maxLength: MAX_BOOKABLE_NAME_LENGTH });
}

function isAtRest(value: unknown): value is AtRest {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.id === "string" &&
    typeof r.name === "string" &&
    typeof r.slotMinutes === "number" &&
    typeof r.timezone === "string" &&
    typeof r.createdAt === "number" &&
    typeof r.keyHash === "string" &&
    (r.owner === undefined || typeof r.owner === "string") &&
    (r.bookingMode === undefined || isBookingMode(r.bookingMode)) &&
    (r.removedFloorRevision === undefined || typeof r.removedFloorRevision === "number")
  );
}

/**
 * On the disk, the hours of one that is not open yet have another name. A version from before imports
 * ignores `notOpenYet`, and would write open hours for any calendar that has some: put back on such a
 * version, the site keeps these closed.
 */
type AtRest = Omit<StoredRecord, "rules" | "unreadRules"> & { readonly weekOnceOpen?: WeekHours; readonly rules?: unknown };
const atRest = ({ unreadRules, ...record }: StoredRecord): AtRest => {
  const asStored = unreadRules === undefined ? record : { ...record, rules: unreadRules };
  if (readNotOpenYet(record.notOpenYet) === null) return asStored;
  const { week, ...others } = asStored;
  return { ...others, weekOnceOpen: week };
};
function fromRest({ weekOnceOpen, rules: stored, ...record }: AtRest): StoredRecord {
  const { rules, unreadable } = readRules(stored);
  if (unreadable.length > 0) console.error(`Booking rules of ${record.id} cannot be read, so nobody can book there until its owner saves them again: ${unreadable.join(", ")}.`);
  return {
    ...record,
    ...(weekOnceOpen && { week: record.week ?? weekOnceOpen }),
    ...(stored !== undefined && { rules }),
    ...(unreadable.length > 0 && { unreadRules: stored }),
  };
}

export const publicBookablesFile = listFile("records", "id");

function readRecords(rows: readonly unknown[], canonicalOwner: (owner: string) => string): Map<string, StoredRecord> {
  // A record that fails its shape check is dropped rather than trusted: a half-written one must not
  // become an unownable bookable. Owners written under another of the provider's issuers are read as
  // the one id that person has now, so they keep their calendars.
  return new Map(
    rows
      .filter(isAtRest)
      .map(fromRest)
      .map((r) => {
        const floor = readFloorPlan(r.floor) ?? readPeopleList(r.floor) ?? undefined;
        if (r.floor && !floor) console.error(`The stored floor plan of ${r.id} cannot be read. The calendar is loaded without it.`);
        return { ...r, floor };
      })
      .map((r) => [r.id, r.owner === undefined ? r : { ...r, owner: canonicalOwner(r.owner) }])
  );
}

/** How a mode is written down (StoredRecord.asksOnlySoon). */
const storedMode = (mode: BookingMode) => ({ bookingMode: mode === "soon" ? "request" : mode, asksOnlySoon: mode === "soon" }) as const;

function toPublic({
  keyHash: _keyHash,
  owner: _owner,
  removedFloorRevision: _removedFloorRevision,
  handover: _handover,
  priceCents,
  currency,
  week,
  requireLoginToBook,
  bookingMode,
  asksOnlySoon,
  rules,
  unreadRules,
  display,
  listing,
  underName,
  floor,
  notOpenYet,
  example: madeUp,
  ...record
}: StoredRecord): BookableRecord {
  const example = Boolean(madeUp);
  return {
    ...record,
    priceCents: priceCents ?? null,
    currency: currency ?? "EUR",
    week: week ?? {},
    // Default ON, including for records written before the field existed.
    requireLoginToBook: requireLoginToBook ?? true,
    bookingMode: bookingMode === "request" && asksOnlySoon ? "soon" : (bookingMode ?? "instant"),
    rules: rules ?? DEFAULT_RULES,
    rulesUnread: unreadRules !== undefined,
    display: isDisplay(display) ? display : DEFAULT_DISPLAY,
    // Whatever reads listings, here or on another server, reads them through this.
    listing: isListing(listing) && !example ? listing : null,
    underName: underName === true,
    floor: floor ?? null,
    partOf: null,
    notOpenYet: readNotOpenYet(notOpenYet),
    example,
  };
}

function handedOver(stored: StoredRecord): HandedOver | undefined {
  return stored.owner === undefined ? undefined : { record: toPublic(stored), owner: stored.owner, handover: Handover.safeParse(stored.handover).data ?? null };
}

/** One table or seat of a calendar, as something to book. */
function itemRecord(stored: StoredRecord, itemId: string): BookableRecord | undefined {
  const calendar = toPublic(stored);
  const item = calendar.floor?.items.find((i) => i.id === itemId);
  if (!item) return undefined;
  return {
    ...calendar,
    id: item.id,
    name: `${calendar.name}, ${item.name}`,
    priceCents: item.priceCents ?? calendar.priceCents,
    week: weekOf(calendar, item.id),
    listing: null,
    floor: null,
    partOf: calendar.id,
  };
}

export function openBookableRegistry(
  path: string,
  opts?: {
    maxEntries?: number;
    /** Maps a stored owner id to the one id its person has now (auth-config.ts canonicalPrincipalId). */
    canonicalOwner?: (owner: string) => string;
  }
): BookableRegistry {
  const maxEntries = opts?.maxEntries ?? MAX_PUBLIC_BOOKABLES;
  const read = (rows: readonly Entry[]) => {
    dropIndexes();
    return readRecords(rows.map(([, row]) => row), opts?.canonicalOwner ?? ((owner) => owner));
  };
  const shared = sharedRows(path, publicBookablesFile, read, atRest);
  const records = {
    get: (id: string) => shared.now().get(id),
    has: (id: string) => shared.now().has(id),
    values: () => shared.now().values(),
    get size() {
      return shared.now().size;
    },
  };

  // The map squares search looks in, built from the records on the first search after a change. Every
  // change ends in write(), and one by another process in a new reading. Both drop them, so they can
  // never disagree with the records.
  const listedGrid = () =>
    geoGrid([...records.values()].flatMap(({ id, listing }) => (isListing(listing) ? [{ id, lat: listing.lat, lon: listing.lon }] : [])));
  const map: { grid: ReturnType<typeof listedGrid> | null } = { grid: null };

  // Which calendar each table or seat is on, by its id. Built and dropped the same way.
  const items: { calendarOf: ReadonlyMap<string, StoredRecord> | null } = { calendarOf: null };
  const calendarOfItem = (id: string): StoredRecord | undefined =>
    (items.calendarOf ??= new Map([...records.values()].flatMap((r) => (r.floor?.items ?? []).map((i) => [i.id, r] as const)))).get(id);
  const dropIndexes = (): void => {
    map.grid = null;
    items.calendarOf = null;
  };

  const write = (id: string, record: StoredRecord | null): void => {
    dropIndexes();
    if (record) shared.change([[id, record]]);
    else shared.change([], [id]);
  };

  // Not a secret: the id is in the public booking URL, so an early return on an unknown id leaks
  // nothing an attacker cannot already see. The key comparison below is the part that is constant time.
  const ownedRecord = (id: string, key: string): StoredRecord | undefined => {
    const record = records.get(id);
    if (!record) return undefined;
    return verifyManageKey(key, record.keyHash) ? record : undefined;
  };

  /**
   * Read an entry and write it anew as one step. Otherwise another process could give the calendar to
   * somebody else in between, and writing the entry back would undo that.
   */
  const inOneStep = <T>(id: string, work: (record: StoredRecord) => T): T | undefined => {
    if (!records.has(id)) return undefined;
    return shared.inOneGo(() => {
      const record = records.get(id);
      return record && work(record);
    });
  };

  return {
    register(input) {
      const name = normalizeBookableName(input.name);
      if (records.has(input.id)) {
        throw new Error(`Bookable ${input.id} is already registered.`);
      }
      if (records.size >= maxEntries) {
        throw new Error("The public registry is full; no new bookables can be created right now.");
      }
      const manageKey = mintManageKey();
      const stored: StoredRecord = {
        id: input.id,
        name,
        slotMinutes: input.slotMinutes,
        timezone: input.timezone,
        createdAt: Date.now(),
        keyHash: hashManageKey(manageKey),
        priceCents: input.priceCents ?? null,
        currency: input.currency ?? "EUR",
        week: input.week ?? {},
        ...(input.owner !== undefined && { owner: input.owner }),
        ...(input.bookingMode !== undefined && storedMode(input.bookingMode)),
        ...(input.rules !== undefined && { rules: input.rules }),
        ...(input.display !== undefined && { display: input.display }),
        ...(input.notOpenYet !== undefined && { notOpenYet: input.notOpenYet }),
        ...(input.example && { example: true }),
      };
      write(stored.id, stored);
      return { record: toPublic(stored), manageKey };
    },

    get(id) {
      const record = records.get(id);
      if (record) return toPublic(record);
      const calendar = calendarOfItem(id);
      return calendar && itemRecord(calendar, id);
    },

    list() {
      return [...records.values()].map(toPublic);
    },

    listOwned(owner) {
      return [...records.values()]
        .filter((r) => r.owner === owner)
        .sort((a, b) => b.createdAt - a.createdAt)
        .map(toPublic);
    },

    listedNear(center, km) {
      const grid = (map.grid ??= listedGrid());
      return grid.near(center, km).flatMap(({ item, km }) => {
        const stored = records.get(item.id);
        const record = stored && toPublic(stored);
        return record?.listing && !record.notOpenYet ? [{ record, listing: record.listing, km }] : [];
      });
    },

    authorizeOwner(id, owner) {
      const record = records.get(id);
      return record && record.owner === owner ? toPublic(record) : undefined;
    },

    ownerOf: (id) => (records.get(id) ?? calendarOfItem(id))?.owner,

    nextFloorRevision(id) {
      const record = records.get(id);
      return (record?.floor?.revision ?? record?.removedFloorRevision ?? 0) + 1;
    },

    floorItems(owner) {
      const count = (of: readonly StoredRecord[]) => of.reduce((n, r) => n + (r.floor?.items.length ?? 0), 0);
      const all = [...records.values()];
      return { owned: count(all.filter((r) => r.owner === owner && !r.example)), all: count(all) };
    },

    updateOwned(id, owner, patch) {
      return inOneStep(id, (record) => {
        if (record.owner !== owner) return undefined;
        const updated: StoredRecord = {
          ...record,
          ...(patch.name !== undefined && { name: normalizeBookableName(patch.name) }),
          ...(patch.slotMinutes !== undefined && { slotMinutes: patch.slotMinutes }),
          ...(patch.priceCents !== undefined && { priceCents: patch.priceCents }),
          ...(patch.currency !== undefined && { currency: patch.currency }),
          ...(patch.week !== undefined && { week: patch.week }),
          ...(patch.requireLoginToBook !== undefined && { requireLoginToBook: patch.requireLoginToBook }),
          ...(patch.bookingMode !== undefined && storedMode(patch.bookingMode)),
          ...(patch.rules !== undefined && { rules: patch.rules, unreadRules: undefined }),
          ...(patch.display !== undefined && { display: patch.display }),
          ...(patch.listing !== undefined && { listing: patch.listing ?? undefined }),
          ...(patch.underName !== undefined && { underName: patch.underName }),
          ...(patch.floor !== undefined && { floor: patch.floor ?? undefined }),
          ...(patch.notOpenYet !== undefined && { notOpenYet: patch.notOpenYet ?? undefined }),
          ...(patch.floor === null && { removedFloorRevision: record.floor?.revision ?? record.removedFloorRevision }),
        };
        write(id, updated);
        return toPublic(updated);
      });
    },

    handedOver(id) {
      const record = records.get(id);
      return record && handedOver(record);
    },

    byClaimCode(code) {
      const hash = hashManageKey(code);
      return [...records.values()].filter((r) => r.handover !== undefined).map(handedOver).find((h) => h?.handover && "hash" in h.handover && h.handover.hash === hash);
    },

    handOver(id, step) {
      const changed = inOneStep(id, (record) => {
        const now = handedOver(record);
        const next = now && step(now);
        if (!next) return null;
        const updated: StoredRecord = {
          ...record,
          handover: next.handover ?? undefined,
          ...(next.notOpenYet !== undefined && { notOpenYet: next.notOpenYet }),
          // The old secret link works no more either: this key is nobody's. And it was the owner before
          // who put it on the page of their name.
          ...(next.owner !== undefined && { owner: next.owner, keyHash: hashManageKey(mintManageKey()), underName: undefined }),
        };
        write(id, updated);
        return toPublic(updated);
      });
      return changed ?? null;
    },

    unregisterOwned(id, owner) {
      const isGone = inOneStep(id, (record) => {
        if (record.owner !== owner) return false;
        write(id, null);
        return true;
      });
      return isGone ?? false;
    },

    authorize(id, key) {
      const record = ownedRecord(id, key);
      return record && toPublic(record);
    },

    rename(id, key, name) {
      // Authorize before validating: an unauthorized caller learns nothing about the name rules.
      return inOneStep(id, () => {
        const record = ownedRecord(id, key);
        if (!record) return undefined;
        const renamed: StoredRecord = { ...record, name: normalizeBookableName(name) };
        write(id, renamed);
        return toPublic(renamed);
      });
    },

    unregister(id, key) {
      const isGone = inOneStep(id, () => {
        if (!ownedRecord(id, key)) return false;
        write(id, null);
        return true;
      });
      return isGone ?? false;
    },

    count() {
      return records.size;
    },
  };
}
