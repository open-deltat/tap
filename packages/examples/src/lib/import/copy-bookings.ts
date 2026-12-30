import { createHash } from "node:crypto";
import { sqlstateOf, type DeltaT } from "@open-deltat/client";
import { opaqueRef, type BookingDetails, type BookingDetailsStore } from "../booking-details";
import type { LabelKind, SourceEntry } from "./source";
import { createTimeline, overlaps, placeEntries, type Crowded, type PlannedBooking, type Span } from "./timeline";

// Making the bookings here match the old calendar. Each booking gets an id worked out from the entry
// it stands for, so a second reading of the same calendar finds them again: what is there stays, what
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

// A booking's id says three things in turn: which entry of the old calendar, at which time, and where
// here. So one that was moved there is still known by the first. An id is a ULID, and those start
// with 0 to 7.
const ENTRY_LETTERS = 9;
const TIME_LETTERS = 9;
const entryPart = ({ uid }: Pick<SourceEntry, "uid">): string => `0${digest([uid], ENTRY_LETTERS)}`;
const timePart = ({ uid, start, end }: Pick<SourceEntry, "uid" | "start" | "end">): string => digest([uid, start, end], TIME_LETTERS);
const keyOf = (entry: SourceEntry): string => `${entryPart(entry)}${timePart(entry)}`;
const KEY_LENGTH = 1 + ENTRY_LETTERS + TIME_LETTERS;
const bookingIdOf = (resourceId: string, { entry, copy, start, end }: PlannedBooking): string => `${keyOf(entry)}${digest([resourceId, copy, start, end], 26 - KEY_LENGTH)}`;

/** Who the owner sees on the booking. */
const whoIs = (entry: SourceEntry): string => entry.name ?? entry.title ?? "Booked in your old calendar";

/** What the owner sees on a booking, beside its time. */
export type Said = Pick<BookingDetails, "name" | "email" | "note">;

interface Imported extends Span {
  readonly id: string;
  readonly said: Said;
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
  const known = new Map((await details.forCalendars(ids)).filter((d) => d.source === "import").map(({ bookingId, name, email, note }) => [bookingId, { name, email, note }]));
  const resources = new Map([...(calendar ? [calendar] : []), ...tables].map((r) => [r.id, r]));
  const at = now();
  return ids.map((resourceId) => {
    const resource = resources.get(resourceId);
    if (!resource) throw new Error(`deltat does not know ${resourceId}`);
    const ahead = (bookings[resourceId] ?? []).filter((b) => b.end > at);
    return {
      resourceId,
      capacity: resource.capacity,
      turnover: resource.bufferAfter ?? 0,
      imported: ahead.flatMap(({ id, start, end }) => {
        const said = known.get(id);
        return said === undefined ? [] : [{ id, start, end, said }];
      }),
      own: [...ahead.filter((b) => !known.has(b.id)), ...(holds[resourceId] ?? []).filter((h) => h.expiresAt > at)],
    };
  });
}

/** Which of these calendars or tables already has a booking for the entry. */
export function whereBefore(present: readonly Present[]): (entry: SourceEntry) => string | undefined {
  const known = new Map(present.flatMap((p) => p.imported.map((b) => [b.id.slice(0, KEY_LENGTH), p.resourceId] as const)));
  return (entry) => known.get(keyOf(entry));
}

/** What is to be on one calendar or table. */
export interface Target {
  readonly resourceId: string;
  readonly entries: readonly SourceEntry[];
  /** Bookings from before, by id, that keep their time, with the entry they now stand for, or null for one that is no longer there. */
  readonly keep: ReadonlyMap<string, SourceEntry | null>;
}

/** An entry as it was copied before: one booking, or the parts of one that found no room whole. */
export interface Before extends Span {
  readonly key: string;
  readonly resourceId: string;
  readonly name: string;
  readonly ids: readonly string[];
}
export interface Wanted {
  readonly key: string;
  readonly resourceId: string;
  readonly entry: SourceEntry;
}

export interface Compared {
  readonly targets: readonly Target[];
  readonly unchanged: readonly Wanted[];
  readonly moved: readonly { readonly from: Before; readonly to: Wanted }[];
  readonly added: readonly Wanted[];
  /** No longer in the old calendar. */
  readonly gone: readonly Before[];
}

export function beforeOn({ resourceId, imported }: Pick<Present, "resourceId" | "imported">): Before[] {
  return [...Map.groupBy(imported, (b) => b.id.slice(0, KEY_LENGTH))].map(([key, parts]) => ({
    key,
    resourceId,
    name: parts[0]?.said.name ?? "",
    start: parts.reduce((n, p) => Math.min(n, p.start), Infinity),
    end: parts.reduce((n, p) => Math.max(n, p.end), -Infinity),
    ids: parts.map((p) => p.id),
  }));
}

/** What the old calendar says now against what was copied from it before, booking by booking. */
export function compare(present: readonly Present[], entriesOn: (resourceId: string) => readonly SourceEntry[], gone: "remove" | "keep"): Compared {
  let old = present.flatMap(beforeOn);
  let now = present.flatMap(({ resourceId }) => [...new Map(entriesOn(resourceId).map((entry): [string, Wanted] => [keyOf(entry), { key: keyOf(entry), resourceId, entry }])).values()]);
  /** Take out of both what is the same by these words. */
  const pair = (ofOld: (b: Before) => readonly unknown[], ofNow: (w: Wanted) => readonly unknown[]) => {
    const waiting = Map.groupBy(old, (b) => JSON.stringify(ofOld(b)));
    const pairs = now.flatMap((to) => {
      const from = waiting.get(JSON.stringify(ofNow(to)))?.shift();
      return from ? [{ from, to }] : [];
    });
    const [usedOld, usedNow] = [new Set(pairs.map((p) => p.from)), new Set(pairs.map((p) => p.to))];
    old = old.filter((b) => !usedOld.has(b));
    now = now.filter((w) => !usedNow.has(w));
    return pairs;
  };
  const uidOf = (key: string) => key.slice(0, 1 + ENTRY_LETTERS);

  const same = pair(
    (b) => [b.resourceId, b.key],
    (w) => [w.resourceId, w.key]
  );
  // Some calendars number everything anew each time. The same person at the same time in the same place is the same booking.
  const renumbered = pair(
    (b) => [b.resourceId, b.start, b.end, b.name],
    (w) => [w.resourceId, w.entry.start, w.entry.end, whoIs(w.entry)]
  );
  // The same entry, for the same person, elsewhere or at another time.
  const moved = [
    ...pair(
      (b) => [b.key, b.name],
      (w) => [w.key, whoIs(w.entry)]
    ),
    ...pair(
      (b) => [uidOf(b.key), b.name, b.resourceId],
      (w) => [uidOf(w.key), whoIs(w.entry), w.resourceId]
    ),
    ...pair(
      (b) => [uidOf(b.key), b.name],
      (w) => [uidOf(w.key), whoIs(w.entry)]
    ),
  ];
  const keep = new Map([
    ...renumbered.flatMap(({ from, to }) => from.ids.map((id) => [id, to.entry] as const)),
    ...(gone === "keep" ? old : []).flatMap((b) => b.ids.map((id) => [id, null] as const)),
  ]);
  const placed = [...same.map((p) => p.to), ...moved.map((p) => p.to), ...now];
  const entries = Map.groupBy(placed, (w) => w.resourceId);
  return {
    targets: present.map(({ resourceId }) => ({ resourceId, entries: (entries.get(resourceId) ?? []).map((w) => w.entry), keep })),
    unchanged: [...same, ...renumbered].map((p) => p.to),
    moved,
    added: now,
    gone: old,
  };
}

type Booking = PlannedBooking & { readonly id: string };
/** A booking that keeps its time and says something else now: more people, another name. */
export interface Updated extends Span {
  readonly id: string;
  readonly entry: SourceEntry;
  readonly before: Said;
  readonly after: Said;
}
/** Everything that is done on one calendar or table, and nothing more: the owner's yes is to exactly this. */
export interface Change {
  readonly resourceId: string;
  readonly wanted: readonly Booking[];
  readonly add: readonly (Booking & { readonly said: Said })[];
  readonly update: readonly Updated[];
  readonly remove: readonly Imported[];
  readonly crowded: readonly Crowded[];
}

/** What has to change on one calendar or table so that it is as `target` says. `by` is what the calendars are told apart by. */
export async function planChange(present: Present, { entries, keep }: Target, by: LabelKind | null): Promise<Change> {
  const kept = present.imported.filter((b) => keep.has(b.id));
  const placed = await placeEntries(entries, { capacity: present.capacity, turnover: present.turnover, taken: present.own, kept, ...(by === null && { placesOf }) });
  const wanted = placed.bookings.map((b) => ({ ...b, id: bookingIdOf(present.resourceId, b) }));
  const there = new Map(present.imported.map((b) => [b.id, b]));
  const stays = new Set([...wanted, ...kept].map((b) => b.id));
  const update = [
    ...wanted.flatMap((b) => (there.has(b.id) ? [{ ...b, after: saidOf(b.entry, by, b.beside) }] : [])),
    // What was at the same time when it was copied is not known any more, so that part of its note stays.
    ...kept.flatMap((b) => {
      const entry = keep.get(b.id);
      const after = entry ? saidOf(entry, by, []) : null;
      return !entry || !after || (b.said.note ?? "").startsWith(`${after.note ?? ""}${after.note === null ? "" : ", "}${BESIDE}`) ? [] : [{ ...b, entry, after }];
    }),
  ].flatMap(({ id, start, end, entry, after }): Updated[] => {
    const before = there.get(id)?.said;
    return before && (before.name !== after.name || before.email !== after.email || before.note !== after.note) ? [{ id, start, end, entry, before, after }] : [];
  });
  return {
    resourceId: present.resourceId,
    wanted,
    add: wanted.filter((b) => !there.has(b.id)).map((b) => ({ ...b, said: saidOf(b.entry, by, b.beside) })),
    update,
    remove: present.imported.filter((b) => !stays.has(b.id)),
    crowded: placed.crowded,
  };
}

/** In one calendar where several fit, a booking takes as many places as it has rooms. */
export const placesOf = (entry: SourceEntry): number => entry.labels.room?.length ?? 1;

const MAX_NOTE_LENGTH = 500;
const BESIDE = "at the same time in your old calendar: ";

function saidOf(entry: SourceEntry, by: LabelKind | null, beside: readonly SourceEntry[]): Said {
  const name = whoIs(entry);
  const note = [
    entry.title === name ? null : entry.title,
    entry.people === null ? null : `${entry.people} ${entry.people === 1 ? "person" : "people"}`,
    entry.phone,
    // What the calendars are told apart by is the calendar it is on. The rest has no other place here.
    ...(["room", "staff", "place"] as const).flatMap((kind) => (kind === by ? [] : [entry.labels[kind]?.join(" and ") ?? null])),
    entry.unconfirmed ? "not confirmed in your old calendar" : null,
    ...beside.map((b) => `${BESIDE}${b.name ?? b.title ?? "another booking"}`),
  ].filter((part) => part !== null);
  return { name, email: entry.email, note: note.length > 0 ? note.join(", ").slice(0, MAX_NOTE_LENGTH) : null };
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
  const createdAt = now();
  await details.put(
    ...changes.flatMap(({ resourceId, add, update }) =>
      [...add, ...update.map(({ id, after }) => ({ id, said: after }))].map(
        ({ id, said }): BookingDetails => ({ ...said, bookingId: id, calendarId: resourceId, account: null, source: "import", createdAt, guestUntold: true })
      )
    )
  );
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
    await details.erase({ bookingId: changes.flatMap((c) => c.remove.map((b) => b.id)) });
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
  const closeAgain = await makeWay(dt, calendarId, added.map((a) => a.booking));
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
    await closeAgain();
    await Promise.all(wideOpen.map((rule) => dt.rules.delete(rule.id)));
  }
}

/**
 * deltat takes no booking in a time the owner has closed for once, but one that was made in the old
 * calendar is there all the same. So the closed time leaves out just what the bookings take until they
 * are made: cut off in between, everything around them is still closed.
 */
async function makeWay(dt: DeltaT, calendarId: string, bookings: readonly NewBooking[]): Promise<() => Promise<void>> {
  const on = Map.groupBy(bookings, (b) => b.resourceId);
  const rules = (await Promise.all([...new Set([calendarId, ...on.keys()])].map((id) => dt.rules.get(id)))).flat();
  const inTheWay = rules.flatMap(({ id, resourceId, start, end, blocking }) => {
    const inside = blocking ? (resourceId === calendarId ? bookings : (on.get(resourceId) ?? [])).filter((b) => overlaps(b, { start, end })) : [];
    if (inside.length === 0) return [];
    const taken = createTimeline<Span>(1);
    inside.forEach((b) => taken.put(b));
    return [{ id, whole: { resourceId, start, end, blocking }, around: taken.open({ start, end }).map((part) => ({ ...part, resourceId, blocking })) }];
  });
  const around = await dt.rules.create(inTheWay.flatMap((r) => r.around));
  for (const { id } of inTheWay) await dt.rules.delete(id);
  return async () => {
    await dt.rules.create(inTheWay.map((r) => r.whole));
    for (const { id } of around) await dt.rules.delete(id);
  };
}
