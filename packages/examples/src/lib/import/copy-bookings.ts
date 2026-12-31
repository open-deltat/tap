import { createHash } from "node:crypto";
import { sqlstateOf, type DeltaT } from "@open-deltat/client";
import { opaqueRef, type BookingDetails, type BookingDetailsStore, type OldEntry } from "../booking-details";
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
/** The same for all dates of a repeating entry, and in every export. */
export const entryIdOf = entryPart;
export const keyOf = (entry: SourceEntry): string => `${entryPart(entry)}${timePart(entry)}`;
const KEY_LENGTH = 1 + ENTRY_LETTERS + TIME_LETTERS;
/** Of a copied booking or what is remembered of one: the same for all that stand for one entry. */
export const keyIn = (id: string): string => id.slice(0, KEY_LENGTH);
export const entryIn = (key: string): string => key.slice(0, 1 + ENTRY_LETTERS);
/** Of a booking for the entry that `key` stands for. */
export const pieceIdOf = (key: string, resourceId: string, { copy, start, end }: Span & { readonly copy: number }): string => `${keyIn(key)}${digest([resourceId, copy, start, end], 26 - KEY_LENGTH)}`;
/** Of what is remembered about an entry that is not exactly one booking. deltat has nothing by that id. */
const oldEntryIdOf = (key: string, resourceId: string): string => `${key}${digest([resourceId, "whole"], 26 - KEY_LENGTH)}`;

/** Who the owner sees on the booking. */
export const whoIs = (entry: SourceEntry): string => entry.name ?? entry.title ?? "Booked in your old calendar";

/** What the owner sees on a booking, beside its time. */
export type Said = Pick<BookingDetails, "name" | "email" | "note" | "answers">;

interface Imported extends Span {
  readonly id: string;
  readonly said: Said;
  /** The same on every booking of one entry. */
  readonly label: string | null;
}

/** What is remembered of an entry that is not exactly one booking (OldEntry). */
export interface Remembered {
  readonly id: string;
  readonly said: Said;
  readonly oldEntry: OldEntry;
}

/** What is on one calendar or table now and not over yet. */
export interface Present {
  readonly resourceId: string;
  readonly capacity: number;
  readonly turnover: number;
  readonly imported: readonly Imported[];
  readonly remembered: readonly Remembered[];
  /** Booked or held here by people. */
  readonly own: readonly Span[];
}

export async function readPresent({ dt, details, now }: CopyDeps, calendarId: string, resourceIds: readonly string[]): Promise<Present[]> {
  const ids = [...resourceIds];
  const [calendar, tables, holds] = await Promise.all([dt.resources.find(calendarId), dt.resources.get({ parentId: calendarId }), dt.holds.getMany(ids)]);
  // After the holds, so that one that becomes a booking in between is still seen.
  const bookings = await dt.bookings.getMany(ids);
  const rows = (await details.forCalendars(ids)).filter((d) => d.source === "import");
  const known = new Map(rows.map(({ bookingId, name, email, note, answers }) => [bookingId, { name, email, note, answers }]));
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
      imported: ahead.flatMap(({ id, start, end, label }) => {
        const said = known.get(id);
        return said === undefined ? [] : [{ id, start, end, said, label }];
      }),
      remembered: rows.flatMap(({ calendarId: on, bookingId, name, email, note, answers, oldEntry }) =>
        on === resourceId && oldEntry && oldEntry.end > at ? [{ id: bookingId, said: { name, email, note, answers }, oldEntry }] : []
      ),
      own: [...ahead.filter((b) => !known.has(b.id)), ...(holds[resourceId] ?? []).filter((h) => h.expiresAt > at)],
    };
  });
}

/** Which of these calendars or tables already has a booking for the entry. */
export function whereBefore(present: readonly Present[]): (entry: SourceEntry) => string | undefined {
  const known = new Map(present.flatMap((p) => [...p.imported, ...p.remembered].map((b) => [keyIn(b.id), p.resourceId] as const)));
  return (entry) => known.get(keyOf(entry));
}

/** What is to be on one calendar or table. */
export interface Target {
  readonly resourceId: string;
  readonly entries: readonly SourceEntry[];
  /** Bookings from before, by id, that keep their time, with the entry they now stand for, or null for one that is no longer there. */
  readonly keep: ReadonlyMap<string, SourceEntry | null>;
}

/** An entry as it was copied before, with its whole time, also where that is several bookings or none. */
export interface Before extends Span {
  readonly key: string;
  readonly resourceId: string;
  readonly name: string;
  /** Its bookings, and what is remembered of it. */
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

export function beforeOn({ resourceId, imported, remembered }: Pick<Present, "resourceId" | "imported" | "remembered">): Before[] {
  const all = [...remembered.map(({ id, said, oldEntry: { start, end } }) => ({ id, said, start, end })), ...imported];
  return [...Map.groupBy(all, (b) => keyIn(b.id))].map(([key, parts]) => ({
    key,
    resourceId,
    name: parts[0]?.said.name ?? "",
    start: parts.reduce((n, p) => Math.min(n, p.start), Infinity),
    end: parts.reduce((n, p) => Math.max(n, p.end), -Infinity),
    ids: parts.map((p) => p.id),
  }));
}

/** The one that starts closest to `start`, and the earlier of two that are as close. */
const nearestTo = <T>(start: number, all: readonly T[], startOf: (one: T) => number): T | undefined =>
  all.reduce<T | undefined>((best, one) => {
    if (best === undefined) return one;
    const [far, near] = [Math.abs(startOf(best) - start), Math.abs(startOf(one) - start)];
    return near < far || (near === far && startOf(one) < startOf(best)) ? one : best;
  }, undefined);

/** What the old calendar says now against what was copied from it before, booking by booking. `staysTaken` is asked about each that is no longer there. */
export function compare(present: readonly Present[], entriesOn: (resourceId: string) => readonly SourceEntry[], staysTaken: (b: Before) => boolean): Compared {
  const allOld = present.flatMap(beforeOn);
  const allNow = present.flatMap(({ resourceId }) => [...new Map(entriesOn(resourceId).map((entry): [string, Wanted] => [keyOf(entry), { key: keyOf(entry), resourceId, entry }])).values()]);
  let [old, now] = [allOld, allNow];
  type Pair = { readonly from: Before; readonly to: Wanted };
  const takeOut = (pairs: readonly Pair[]): readonly Pair[] => {
    const [usedOld, usedNow] = [new Set(pairs.map((p) => p.from)), new Set(pairs.map((p) => p.to))];
    old = old.filter((b) => !usedOld.has(b));
    now = now.filter((w) => !usedNow.has(w));
    return pairs;
  };
  /** Take out of both what is the same by these words. */
  const pair = (ofOld: (b: Before) => readonly unknown[], ofNow: (w: Wanted) => readonly unknown[]) => {
    const waiting = Map.groupBy(old, (b) => JSON.stringify(ofOld(b)));
    return takeOut(
      now.flatMap((to) => {
        const from = waiting.get(JSON.stringify(ofNow(to)))?.shift();
        return from ? [{ from, to }] : [];
      })
    );
  };
  /**
   * The same for the dates of one entry, which can be many. Where one of them is cancelled and another
   * is new at the far end, nobody moved anything. So two belong together only where each is the
   * closest to the other, also among those that stayed.
   */
  const pairDates = (where: (at: { readonly resourceId: string }) => string) => {
    const [before, after] = [
      Map.groupBy(allOld, (b) => JSON.stringify([entryIn(b.key), b.name, where(b)])),
      Map.groupBy(allNow, (w) => JSON.stringify([entryIn(w.key), whoIs(w.entry), where(w)])),
    ];
    const isOpen = new Set(old);
    return takeOut(
      now.flatMap((to) => {
        const same = JSON.stringify([entryIn(to.key), whoIs(to.entry), where(to)]);
        const from = nearestTo(to.entry.start, before.get(same) ?? [], (b) => b.start);
        if (!from || !isOpen.has(from) || nearestTo(from.start, after.get(same) ?? [], (w) => w.entry.start) !== to) return [];
        isOpen.delete(from);
        return [{ from, to }];
      })
    );
  };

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
    ...pairDates((at) => at.resourceId),
    ...pairDates(() => ""),
  ];
  const keep = new Map([
    ...renumbered.flatMap(({ from, to }) => from.ids.map((id) => [id, to.entry] as const)),
    ...old.filter(staysTaken).flatMap((b) => b.ids.map((id) => [id, null] as const)),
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

/** A booking to make, with the label that it shares with the others of its entry. */
type Added = Span & { readonly id: string; readonly said: Said; readonly label: string };
/** An entry that keeps its time and says something else now: more people, another name. */
export interface Updated {
  readonly entry: SourceEntry;
  /** Its bookings, and what is remembered of it. */
  readonly ids: readonly string[];
  readonly before: Said;
  readonly after: Said;
}
/** Everything that is done on one calendar or table, and nothing more: the owner's yes is to exactly this. */
export interface Change {
  readonly resourceId: string;
  /** The entries that have a booking on it afterwards. */
  readonly placed: readonly SourceEntry[];
  readonly add: readonly Added[];
  readonly remember: readonly Remembered[];
  readonly update: readonly Updated[];
  readonly remove: readonly Imported[];
  /** What was remembered of entries that are one booking now, or gone. */
  readonly forget: readonly string[];
  readonly crowded: readonly Crowded[];
}

/** All of it as text, to compare it and to show what is different. */
export const inWords = ({ name, email, note, answers }: Said) => ({ name, email, note, answers: answers?.map((a) => `${a.question}: ${a.answer}`).join(", ") || null });
export const SAID_PARTS = ["name", "email", "note", "answers"] as const;

const isSame = (a: Said, b: Said): boolean => {
  const [before, after] = [inWords(a), inWords(b)];
  return SAID_PARTS.every((part) => before[part] === after[part]);
};

/**
 * What took several tables in one go stays one booking, so that cancelling it cancels all of it. The
 * label is what ties them together. Not where a table has only some of the time: what is remembered of
 * such an entry goes by a label of its own.
 */
export function keptTogether(present: readonly Present[], changes: readonly Change[]): Change[] {
  const apart = new Set([...present.flatMap((p) => p.remembered), ...changes.flatMap((c) => c.remember)].map((r) => keyIn(r.id)));
  const labels = new Map(present.flatMap((p) => p.imported.map((b) => [keyIn(b.id), b.label] as const)));
  return changes.map((change) => ({
    ...change,
    add: change.add.map((b) => {
      const key = keyIn(b.id);
      if (apart.has(key)) return b;
      const label = labels.get(key) ?? b.label;
      labels.set(key, label);
      return { ...b, label };
    }),
  }));
}

/** What has to change on one calendar or table so that it is as `target` says. `by` is what the calendars are told apart by. */
export async function planChange(present: Present, { entries, keep }: Target, by: LabelKind | null): Promise<Change> {
  const { resourceId, capacity, turnover, imported, remembered, own } = present;
  const kept = imported.filter((b) => keep.has(b.id));
  const placed = await placeEntries(entries, { capacity, turnover, taken: own, kept, placesOf: placesOf(by) });

  const labels = new Map([...imported.map((b) => [keyIn(b.id), b.label] as const), ...remembered.map((r) => [keyIn(r.id), r.oldEntry.label] as const)]);
  const labelOf = (key: string): string => {
    const label = labels.get(key) ?? opaqueRef();
    labels.set(key, label);
    return label;
  };
  const wanted = placed.bookings.map((b) => ({ ...b, id: pieceIdOf(keyOf(b.entry), resourceId, b) }));
  const inPieces = placed.inPieces.map(({ entry, places, lacks }) => {
    const { start, end, wholeDay } = entry;
    return { entry, id: oldEntryIdOf(keyOf(entry), resourceId), said: saidOf(entry, by), oldEntry: { label: labelOf(keyOf(entry)), start, end, wholeDay, places, lacks: [...lacks] } };
  });

  const there = new Map([...imported, ...remembered].map((b) => [b.id, b.said]));
  const stays = new Set([...wanted, ...inPieces, ...kept].map((b) => b.id));
  const nowSays = [
    ...[...wanted, ...inPieces].map(({ id, entry }) => ({ id, entry })),
    ...[...kept, ...remembered].flatMap(({ id }) => {
      const entry = keep.get(id);
      return entry ? [{ id, entry }] : [];
    }),
  ];
  return {
    resourceId,
    placed: [...new Set(wanted.map((b) => b.entry))],
    add: wanted.filter((b) => !there.has(b.id)).map(({ id, start, end, entry }) => ({ id, start, end, said: saidOf(entry, by), label: labelOf(keyOf(entry)) })),
    remember: inPieces.map(({ id, said, oldEntry }) => ({ id, said, oldEntry })),
    update: [...Map.groupBy(nowSays, (n) => n.entry)].flatMap(([entry, all]): Updated[] => {
      const after = saidOf(entry, by);
      const ids = all.map((n) => n.id).filter((id) => there.has(id));
      const [before] = ids.flatMap((id) => there.get(id) ?? []).filter((said) => !isSame(said, after));
      return before ? [{ entry, ids, before, after }] : [];
    }),
    remove: imported.filter((b) => !stays.has(b.id)),
    forget: remembered.map((r) => r.id).filter((id) => !stays.has(id) && !keep.has(id)),
    crowded: placed.crowded,
  };
}

/** In one calendar where several fit, a booking takes as many places as it has rooms. Told apart by something, it takes one of each. */
export const placesOf =
  (by: LabelKind | null) =>
  (entry: SourceEntry): number =>
    entry.places ?? (by === null ? (entry.labels.room?.length ?? 1) : 1);

const MAX_NOTE_LENGTH = 500;

function saidOf(entry: SourceEntry, by: LabelKind | null): Said {
  const name = whoIs(entry);
  const note = [
    entry.title === name ? null : entry.title,
    entry.people === null ? null : `${entry.people} ${entry.people === 1 ? "person" : "people"}`,
    entry.phone,
    // What the calendars are told apart by is the calendar it is on. The rest has no other place here.
    ...(["room", "staff", "place"] as const).flatMap((kind) => (kind === by ? [] : [entry.labels[kind]?.join(" and ") ?? null])),
    entry.unconfirmed ? "not confirmed in your old calendar" : null,
    entry.note ?? null,
  ].filter((part) => part !== null);
  return { name, email: entry.email, note: note.length > 0 ? note.join(", ").slice(0, MAX_NOTE_LENGTH) : null, answers: entry.answers };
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
export async function applyChanges(
  { dt, details, now }: CopyDeps,
  calendarId: string,
  changes: readonly Pick<Change, "resourceId" | "add" | "remember" | "update" | "remove" | "forget">[]
): Promise<{ refused: number }> {
  const stored = new Map((await details.forCalendars(changes.map((c) => c.resourceId))).map((d) => [d.bookingId, d]));
  const createdAt = now();
  await details.put(
    ...changes.flatMap(({ resourceId, add, remember, update }): BookingDetails[] => [
      ...update.flatMap(({ ids, after }) => ids.flatMap((id) => stored.get(id) ?? []).map((row) => ({ ...row, ...after }))),
      ...[...add, ...remember].map((b) => ({
        ...{ ...b.said, bookingId: b.id, calendarId: resourceId, account: null, source: "import" as const, createdAt, guestUntold: true },
        ...("oldEntry" in b && { oldEntry: b.oldEntry }),
      })),
    ])
  );
  const added = changes.flatMap((change) => {
    const leaving = createTimeline<Span>(1);
    change.remove.forEach((b) => leaving.put(b));
    return change.add.map((b) => ({
      needsRoom: leaving.at(b).length > 0,
      booking: { id: b.id, resourceId: change.resourceId, start: b.start, end: b.end, label: b.label },
    }));
  });
  const remove = async () => {
    for (const { id } of changes.flatMap((c) => c.remove)) {
      await dt.bookings.cancel(id);
    }
    // In one go, and by the sweep if this is cut off.
    await details.erase({ bookingId: changes.flatMap((c) => [...c.remove.map((b) => b.id), ...c.forget]) });
  };
  if (added.length === 0) {
    await remove();
    return { refused: 0 };
  }

  // Old bookings are also outside the opening hours, and further ahead than those are written. deltat
  // refuses both, so the calendar is open for all of it meanwhile.
  await closeLeftOpen(dt, calendarId);
  const start = added.reduce((n, { booking }) => Math.min(n, booking.start), Infinity);
  const end = added.reduce((n, { booking }) => Math.max(n, booking.end), -Infinity);
  const wideOpen = await dt.rules.create([{ resourceId: calendarId, start: justBefore(start), end, blocking: false }]);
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

const MINUTE = 60_000;
/** Opening hours start on a full minute. Starting just before one, the wide opening is told from them also by a process that knows nothing of the one that made it. */
const justBefore = (start: number): number => Math.floor(start / MINUTE) * MINUTE - 1;

/** Take away a wide opening that was cut off before its end. Only while nothing is being copied into the calendar. */
export async function closeLeftOpen(dt: DeltaT, calendarId: string): Promise<void> {
  const left = (await dt.rules.get(calendarId)).filter((r) => !r.blocking && r.start === justBefore(r.start + 1));
  for (const { id } of left) await dt.rules.delete(id);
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
