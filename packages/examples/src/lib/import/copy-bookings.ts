import { createHash } from "node:crypto";
import { sqlstateOf, type DeltaT } from "@open-deltat/client";
import { opaqueRef, type BookingDetails, type BookingDetailsStore } from "../booking-details";
import type { SourceEntry } from "./source";
import { createTimeline, placeEntries, type Crowded, type PlannedBooking, type Span } from "./timeline";

// Making the bookings here match the old calendar. Each booking gets an id worked out from the entry
// it stands for, so a second import of the same calendar finds them again: what is there stays, what
// is new is added, and nothing is ever there twice, also when an import was cut off halfway.
//
// Names and emails go to booking-details only, like those of every other booking. deltat gets times.

export interface CopyDeps {
  readonly dt: DeltaT;
  readonly details: BookingDetailsStore;
  readonly now: () => number;
}

/** deltat takes a thousand in one go. Half of that keeps other bookings from waiting long. */
const BATCH = 500;

const ID_LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const digest = (said: readonly unknown[], length: number): string =>
  [...createHash("sha256").update(JSON.stringify(said)).digest()]
    .slice(0, length)
    .map((byte) => ID_LETTERS[byte % 32])
    .join("");

/** The first half of a booking's id says which entry it stands for, wherever that entry was put. */
const KEY_LENGTH = 16;
export const entryKey = ({ uid, start, end }: Pick<SourceEntry, "uid" | "start" | "end">): string =>
  // An id is a ULID, and those start with 0 to 7.
  `0${digest([uid, start, end], KEY_LENGTH - 1)}`;
const keyOfId = (bookingId: string): string => bookingId.slice(0, KEY_LENGTH);
const bookingIdOf = (resourceId: string, { entry, copy, start, end }: PlannedBooking): string =>
  `${entryKey(entry)}${digest([resourceId, copy, start, end], 26 - KEY_LENGTH)}`;

interface Imported extends Span {
  readonly id: string;
}

/** What is on one calendar or table now and not over yet. */
export interface Present {
  readonly resourceId: string;
  readonly capacity: number;
  readonly turnover: number;
  readonly imported: readonly Imported[];
  /** Booked or held here by people. */
  readonly own: readonly Span[];
}

export async function readPresent({ dt, details, now }: CopyDeps, calendarId: string, resourceIds: readonly string[]): Promise<Present[]> {
  const ids = [...resourceIds];
  const [calendar, tables, holds] = await Promise.all([dt.resources.find(calendarId), dt.resources.get({ parentId: calendarId }), dt.holds.getMany(ids)]);
  // After the holds, so that one that becomes a booking in between is still seen.
  const bookings = await dt.bookings.getMany(ids);
  const resources = new Map([...(calendar ? [calendar] : []), ...tables].map((r) => [r.id, r]));
  const at = now();
  return Promise.all(
    ids.map(async (resourceId) => {
      const resource = resources.get(resourceId);
      if (!resource) throw new Error(`deltat does not know ${resourceId}`);
      const fromImport = new Set((await details.forCalendar(resourceId)).filter((d) => d.source === "import").map((d) => d.bookingId));
      const ahead = (bookings[resourceId] ?? []).filter((b) => b.end > at);
      return {
        resourceId,
        capacity: resource.capacity,
        turnover: resource.bufferAfter ?? 0,
        imported: ahead.filter((b) => fromImport.has(b.id)),
        own: [...ahead.filter((b) => !fromImport.has(b.id)), ...(holds[resourceId] ?? []).filter((h) => h.expiresAt > at)],
      };
    })
  );
}

/** Which of these calendars or tables already has a booking for the entry. */
export function whereBefore(present: readonly Present[]): (entry: SourceEntry) => string | undefined {
  const known = new Map(present.flatMap((p) => p.imported.map((b) => [keyOfId(b.id), p.resourceId] as const)));
  return (entry) => known.get(entryKey(entry));
}

export interface Change {
  readonly resourceId: string;
  readonly wanted: readonly (PlannedBooking & { readonly id: string })[];
  readonly add: readonly (PlannedBooking & { readonly id: string })[];
  readonly remove: readonly Imported[];
  readonly unchanged: number;
  /** Bookings from before that the entries no longer have, whether they go or stay. */
  readonly missing: number;
  readonly crowded: readonly Crowded[];
}

/** What has to change on one calendar or table so that it shows these entries. `gone` says what happens to bookings the old calendar no longer has. */
export async function planChange(present: Present, entries: readonly SourceEntry[], gone: "remove" | "keep"): Promise<Change> {
  const keys = new Set(entries.map(entryKey));
  const missing = present.imported.filter((b) => !keys.has(keyOfId(b.id)));
  const kept = gone === "keep" ? missing : [];
  const placed = await placeEntries(entries, { capacity: present.capacity, turnover: present.turnover, taken: [...present.own, ...kept] });
  const wanted = placed.bookings.map((b) => ({ ...b, id: bookingIdOf(present.resourceId, b) }));
  const there = new Set(present.imported.map((b) => b.id));
  const stays = new Set([...wanted, ...kept].map((b) => b.id));
  return {
    resourceId: present.resourceId,
    wanted,
    add: wanted.filter((b) => !there.has(b.id)),
    remove: present.imported.filter((b) => !stays.has(b.id)),
    unchanged: wanted.filter((b) => there.has(b.id)).length,
    missing: missing.length,
    crowded: placed.crowded,
  };
}

const MAX_NOTE_LENGTH = 500;

function detailsOf({ id, entry, beside }: Change["wanted"][number], resourceId: string, createdAt: number): BookingDetails {
  const name = entry.name ?? entry.title ?? "Booked in your old calendar";
  const note = [
    entry.title === name ? null : entry.title,
    entry.people === null ? null : `${entry.people} ${entry.people === 1 ? "person" : "people"}`,
    entry.phone,
    entry.unconfirmed ? "not confirmed in your old calendar" : null,
    ...beside.map((b) => `at the same time in your old calendar: ${b.name ?? b.title ?? "another booking"}`),
  ].filter((part) => part !== null);
  return {
    bookingId: id,
    calendarId: resourceId,
    account: null,
    name,
    email: entry.email,
    note: note.length > 0 ? note.join(", ").slice(0, MAX_NOTE_LENGTH) : null,
    source: "import",
    createdAt,
  };
}

type NewBooking = { id: string; resourceId: string; start: number; end: number; label: string };

/** Returns how many deltat refused because somebody else has the time by now. */
async function book(dt: DeltaT, items: readonly NewBooking[]): Promise<number> {
  if (items.length === 0) return 0;
  try {
    await dt.bookings.create([...items]);
    return 0;
  } catch (err) {
    const state = sqlstateOf(err);
    // One in the batch is there already (an answer that got lost) or no longer fits. Halve it until that one stands alone.
    if (state !== "23505" && state !== "40001") throw err;
    if (items.length === 1) return state === "23505" ? 0 : 1;
    const middle = Math.floor(items.length / 2);
    return (await book(dt, items.slice(0, middle))) + (await book(dt, items.slice(middle)));
  }
}

/**
 * Carry the changes out. Only while nobody can get a new hold on the calendar (closing.ts).
 *
 * Stopped halfway, it leaves too much blocked and never too little, wherever that is possible: what
 * doesn't need the room of a removed booking is added first. Doing it again finishes it.
 */
export async function applyChanges({ dt, details, now }: CopyDeps, calendarId: string, changes: readonly Change[]): Promise<{ refused: number }> {
  await details.putMany(changes.flatMap((c) => c.wanted.map((b) => detailsOf(b, c.resourceId, now()))));
  const added = changes.flatMap((change) => {
    const leaving = createTimeline<Span>(1);
    change.remove.forEach((b) => leaving.put(b));
    return change.add.map((b) => ({
      needsRoom: leaving.at(b).length > 0,
      booking: { id: b.id, resourceId: change.resourceId, start: b.start, end: b.end, label: opaqueRef() },
    }));
  });
  const remove = async () => {
    for (const { id } of changes.flatMap((c) => c.remove)) {
      await dt.bookings.cancel(id);
    }
    // In one go, and by the sweep if this is cut off.
    await details.eraseMany(changes.flatMap((c) => c.remove.map((b) => b.id)));
  };
  if (added.length === 0) {
    await remove();
    return { refused: 0 };
  }

  // Old bookings are also outside the opening hours, and further ahead than those are written. deltat
  // refuses both, so the calendar is open for all of it meanwhile. If this is cut off, the daily
  // roll-forward, which also runs at every start, takes the rule away again.
  const start = added.reduce((n, { booking }) => Math.min(n, booking.start), Infinity);
  const end = added.reduce((n, { booking }) => Math.max(n, booking.end), -Infinity);
  const wideOpen = await dt.rules.create([{ resourceId: calendarId, start, end, blocking: false }]);
  try {
    const inBatches = async (items: readonly NewBooking[]): Promise<number> => {
      let refused = 0;
      for (let from = 0; from < items.length; from += BATCH) refused += await book(dt, items.slice(from, from + BATCH));
      return refused;
    };
    const first = await inBatches(added.filter((a) => !a.needsRoom).map((a) => a.booking));
    await remove();
    const rest = await inBatches(added.filter((a) => a.needsRoom).map((a) => a.booking));
    return { refused: first + rest };
  } finally {
    await Promise.all(wideOpen.map((rule) => dt.rules.delete(rule.id)));
  }
}
