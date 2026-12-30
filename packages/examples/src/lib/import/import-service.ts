import { createHash, randomUUID } from "node:crypto";
import type { DeltaT } from "@open-deltat/client";
import { z } from "zod";
import { DetailsFull, type BookingDetailsStore } from "../booking-details";
import type { Outcome } from "../bookable-service";
import { calendarWrites } from "../calendar-writes";
import { whileClosing } from "../closing";
import { MAX_CALENDARS_PER_OWNER, type MyCalendarsService } from "../my-calendars";
import { deleteOwnedCalendar, openOwnedCalendar } from "../owned-calendar-service";
import { resourceIdsOf, type BookableRecord, type BookableRegistry, type NotOpenYet } from "../public-bookables";
import type { Purchases } from "../purchase-service";
import type { RateLimiter } from "../rate-limit";
import { applyChanges, planChange, readPresent, whereBefore, type Change } from "./copy-bookings";
import { calendarUrl, fetchLink } from "./fetch-link";
import { sameName, shareOut, splitBy } from "./guess";
import type { ImportRecord, Imports } from "./imports";
import { readSource, type SourceReading } from "./read-source";
import { Temporal, isPlace, sayWhen, type Read, type SourceEntry, type Window } from "./source";
import { TooMuchWork } from "./turns";
import { MAX_BOOKINGS, planOf, understand, type Choices, type Layout, type Summary, type Understanding } from "./understand";

// Bringing an old calendar over: read it, show what was understood, make the calendars with their
// bookings, and decide the day they take over.
//
// The rule behind all of it is that exactly one calendar takes bookings at any time. Until the owner
// switches, that is the old one: ours stays closed and, given a link, reads the old one again every
// hour. From the switch on it is ours, and the link is forgotten. Nothing is ever written to the old
// calendar, so there is no two-way sync and nothing to reconcile.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** The past shows when a place is really open; half a year covers a season. */
const LOOK_BACK_MS = 182 * DAY;
const LOOK_AHEAD_MS = 365 * DAY;
/** A year is the furthest a repeating entry is written out, and a single one further off than this is a typing mistake. */
const FURTHEST_MS = 5 * 365 * DAY;
const READ_EVERY_MS = HOUR;
/** An assistant that lost the answer asks again within minutes. A person who wants it twice waits longer or deletes the first. */
const SAME_AGAIN_MS = 10 * 60_000;

export type Source = { readonly kind: "file"; readonly bytes: Uint8Array } | { readonly kind: "link"; readonly url: string };

export const StartSchema = z.discriminatedUnion("when", [
  /** With a link, the old calendar is read a last time first. `unread` opens even if that fails, because an old account that was closed never answers again. */
  z.strictObject({ when: z.literal("now"), unread: z.boolean().optional() }),
  z.strictObject({ when: z.literal("later") }),
  z.strictObject({ when: z.literal("on"), day: z.iso.date("A day is written YYYY-MM-DD.") }),
]);
export type Start = z.infer<typeof StartSchema>;

export interface ImportView {
  readonly id: string;
  readonly name: string;
  readonly calendars: readonly { readonly id: string; readonly name: string }[];
  /** Tables of its plan, or 0 where people book the calendars themselves. */
  readonly tables: number;
  readonly state: { readonly is: "open" } | { readonly is: "waiting"; readonly until: string | null };
  /** Where it is read again from, as a host name only. */
  readonly readsFrom: string | null;
  readonly lastRead: ImportRecord["lastRead"];
}

/** What a newer export changes. */
export interface Difference {
  readonly add: number;
  readonly remove: number;
  readonly unchanged: number;
  /** Bookings copied before that the newer export no longer has, whether they go or stay. */
  readonly missing: number;
  /** Entries at a time somebody has booked here. Both are sold, so the owner has to talk to one of them. */
  readonly clashes: readonly { readonly when: string; readonly title: string | null }[];
  /** Rooms the newer export has and the first one didn't. They have no calendar here. */
  readonly newParts: readonly string[];
  readonly unreadable: readonly string[];
}

export interface ImportDeps {
  readonly dt: DeltaT;
  readonly registry: BookableRegistry;
  readonly details: BookingDetailsStore;
  readonly calendars: Pick<MyCalendarsService, "create">;
  readonly payments: Pick<Purchases, "refundCalendar">;
  readonly imports: Imports;
  readonly limiter: RateLimiter;
  readonly fetchLink?: (url: string) => Promise<Read<Uint8Array>>;
  readonly now?: () => number;
}

export interface PreviewInput {
  readonly source: Source;
  readonly choices: Choices;
  readonly browserZone: string | null;
}

export interface ImportService {
  /** What was understood, and nothing made. */
  preview(owner: string, input: PreviewInput): Promise<Outcome<Understanding>>;
  create(owner: string, input: PreviewInput & { start: Start }): Promise<Outcome<{ import: ImportView; summary: Summary }>>;
  /** Read a newer export, or the link again. With `apply` false it only says what would change. */
  refresh(owner: string, importId: string, input: { source: Source | null; gone: "remove" | "keep"; apply: boolean }): Promise<Outcome<Difference>>;
  /** Change when it opens. "now" reads the link a last time and opens. */
  setStart(owner: string, importId: string, start: Start): Promise<Outcome<ImportView>>;
  /** Take back an import that is not open yet, with its calendars. */
  undo(owner: string, importId: string): Promise<Outcome<null>>;
  list(owner: string): ImportView[];
  /** Read the links that are due, and open what reached its day. */
  tick(): Promise<void>;
  /** At start-up: remove what an import that was cut off left behind. */
  cleanUp(): Promise<void>;
}

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });

const NOT_YOURS = "You have no import like that.";
const BAD_ZONE = "Use a place-based time zone such as Europe/Berlin.";
const TOO_SLOW = "That calendar takes too long to work out. Export a shorter period, or one calendar at a time.";
const NO_ROOM = "This server has no room for that many bookings right now, so none were copied. Export a shorter period, or ask whoever runs it for more room.";
const NOT_READ ="Something broke while reading that calendar. Try again.";
const NOT_MADE ="Something broke on the way, and nothing was created. Try again.";
const NOT_FINISHED = "Something broke on the way. Nothing is lost: do the same again and it goes on where it stopped.";
const FILE_WITHOUT_DAY =
  "A file only knows what was booked when you exported it. Choose “later”, and on the day give us a newer export and open it. Or give us the calendar's link, which can be read again on the day.";

const today = (now: number, zone: string): string => Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(zone).toPlainDate().toString();

export function createImportService(deps: ImportDeps): ImportService {
  const now = deps.now ?? Date.now;
  const copy = { dt: deps.dt, details: deps.details, now };
  const owned = { dt: deps.dt, registry: deps.registry, payments: deps.payments, now };
  const oneAtATime = <T>(key: string, work: () => Promise<T>) => calendarWrites(`import ${key}`, work);

  const window = (): Window => ({ from: now() - LOOK_BACK_MS, now: now(), until: now() + LOOK_AHEAD_MS });

  async function readFrom(source: Source, choices: Pick<Choices, "zone" | "csv">, browserZone: string | null): Promise<Read<SourceReading>> {
    const bytes = source.kind === "file" ? ok(source.bytes) : await (deps.fetchLink ?? fetchLink)(source.url);
    if (!bytes.ok) return bytes;
    const read = await readSource(bytes.value, { window: window(), zone: choices.zone ?? null, fallback: browserZone ?? "UTC", csv: choices.csv });
    if (!read.ok) return read;
    const isFar = (e: SourceEntry) => e.end > now() + FURTHEST_MS;
    const far = read.value.entries.filter(isFar).map((e) => `one on ${sayWhen(e.start, "UTC")}, which is too far away`);
    return far.length === 0 ? read : ok({ ...read.value, entries: read.value.entries.filter((e) => !isFar(e)), unreadable: [...read.value.unreadable, ...far] });
  }

  /** For what an owner asks for and that reads a calendar: only so many an hour. */
  const limited = async <T>(owner: string, broken: string, work: () => Promise<Outcome<T>>): Promise<Outcome<T>> =>
    deps.limiter.check(owner).allowed ? guarded(work, broken) : fail("That was a lot of calendars in one hour. Try again later.");

  /** One answer for a file that is too much work, wherever it turned out to be. */
  const guarded = async <T>(work: () => Promise<Outcome<T>>, broken: string): Promise<Outcome<T>> =>
    work().catch((err: unknown) => {
      if (err instanceof TooMuchWork) return fail(TOO_SLOW);
      if (err instanceof DetailsFull) {
        // The one limit all owners share, so whoever runs the site has to hear of it.
        console.error(`import refused: ${err.message}`);
        return fail(NO_ROOM);
      }
      // Never the entry itself: it can hold somebody's name.
      console.error("import failed:", err instanceof Error ? err.message : "unknown error");
      return fail(broken);
    });

  async function preview(owner: string, { source, choices, browserZone }: PreviewInput): Promise<Outcome<Understanding>> {
    if (choices.zone !== undefined && choices.zone !== "UTC" && !isPlace(choices.zone)) return fail(BAD_ZONE);
    const reading = await readFrom(source, choices, browserZone);
    if (!reading.ok) return reading;
    const { now: at, until } = window();
    return understand(reading.value, choices, { now: at, until, browserZone, calendarsLeft: MAX_CALENDARS_PER_OWNER - deps.registry.listOwned(owner).length });
  }

  const calendarsOf = (record: ImportRecord): BookableRecord[] => record.calendarIds.flatMap((id) => deps.registry.authorizeOwner(id, record.owner) ?? []);
  const waitingOf = (record: ImportRecord): NotOpenYet | null => calendarsOf(record).map((c) => c.notOpenYet).find((n) => n !== null) ?? null;

  function view(record: ImportRecord): ImportView {
    const calendars = calendarsOf(record);
    const waiting = waitingOf(record);
    return {
      id: record.id,
      name: record.name,
      calendars: calendars.map(({ id, name }) => ({ id, name })),
      tables: calendars.reduce((n, c) => n + (c.floor?.items.length ?? 0), 0),
      state: waiting === null ? { is: "open" } : { is: "waiting", until: waiting.why === "old calendar" ? waiting.until : null },
      readsFrom: record.link === null ? null : (calendarUrl(record.link)?.hostname ?? null),
      lastRead: record.lastRead,
    };
  }

  /** The caller's import, as long as one of its calendars is still there. */
  const mine = (owner: string, id: string): ImportRecord | null => {
    const record = deps.imports.get(id);
    return record?.owner === owner && calendarsOf(record).length > 0 ? record : null;
  };

  const checkStart = (start: Start, zone: string, link: string | null): string | null => {
    if (start.when !== "on") return null;
    if (link === null) return FILE_WITHOUT_DAY;
    if (start.day <= today(now(), zone)) return "Pick a day from tomorrow on, or open it now.";
    return Date.parse(start.day) > now() + LOOK_AHEAD_MS ? "Pick a day within a year." : null;
  };

  /** Delete a calendar nobody could book on yet, and at once the names that came with it. */
  const takeAway = async (owner: string, id: string): Promise<Outcome<null>> => {
    const calendar = deps.registry.get(id);
    const removed = await deleteOwnedCalendar(owned, { id, owner });
    if (removed.ok && calendar) {
      const rows = (await Promise.all(resourceIdsOf(calendar).map((r) => deps.details.forCalendar(r)))).flat();
      await deps.details.eraseMany(rows.map((r) => r.bookingId));
    }
    return removed;
  };

  const discard = async (owner: string, ids: readonly string[]): Promise<void> => {
    for (const id of ids) {
      await takeAway(owner, id).catch((err: unknown) => {
        // It stays closed to everybody, and the next start removes it.
        console.error(`half an import could not be removed (${id}):`, err instanceof Error ? err.message : "unknown error");
      });
    }
  };

  async function makeCalendars(owner: string, layout: Layout): Promise<Outcome<{ calendarIds: string[]; parts: ImportRecord["parts"]; copies: { calendarId: string; targets: { resourceId: string; entries: readonly SourceEntry[] }[] }[] }>> {
    const shape = { timezone: layout.zone, week: layout.week, slotMinutes: layout.slotMinutes, capacity: layout.capacity, notOpenYet: { why: "loading" } as const };
    if (layout.as === "tables") {
      const made = await deps.calendars.create(owner, { ...shape, name: layout.name, floor: planOf(layout.parts) });
      if (!made.ok) return made;
      const { id, floor } = made.value;
      const targets = layout.parts.map((part) => ({ label: part.label, resourceId: floor?.items.find((i) => sameName(i.name) === sameName(part.name))?.id ?? "", entries: part.entries }));
      return ok({ calendarIds: [id], parts: targets.map(({ label, resourceId }) => ({ label, resourceId })), copies: [{ calendarId: id, targets }] });
    }
    const made: { id: string; part: Layout["parts"][number] }[] = [];
    for (const part of layout.parts) {
      const calendar = await deps.calendars.create(owner, { ...shape, name: part.name });
      if (!calendar.ok) {
        await discard(owner, made.map((m) => m.id));
        return calendar;
      }
      made.push({ id: calendar.value.id, part });
    }
    return ok({
      calendarIds: made.map((m) => m.id),
      parts: made.map(({ id, part }) => ({ label: part.label, resourceId: id })),
      copies: made.map(({ id, part }) => ({ calendarId: id, targets: [{ resourceId: id, entries: part.entries }] })),
    });
  }

  /** Make one calendar and its tables show these entries. */
  async function bringUpToDate(calendarId: string, targets: readonly { resourceId: string; entries: readonly SourceEntry[] }[], gone: "remove" | "keep"): Promise<{ refused: number }> {
    const ids = targets.map((t) => t.resourceId);
    return calendarWrites(calendarId, () =>
      whileClosing([calendarId, ...ids], async () => {
        const present = await readPresent(copy, calendarId, ids);
        const changes = await Promise.all(present.map((p, i) => planChange(p, targets[i]?.entries ?? [], gone)));
        return applyChanges(copy, calendarId, changes);
      })
    );
  }

  const setGate = (record: ImportRecord, notOpenYet: NotOpenYet) =>
    calendarsOf(record).forEach((c) => {
      if (c.notOpenYet) deps.registry.updateOwned(c.id, record.owner, { notOpenYet });
    });

  async function open(record: ImportRecord): Promise<Outcome<ImportView>> {
    for (const { id } of calendarsOf(record)) {
      const opened = await openOwnedCalendar(owned, { id, owner: record.owner });
      if (!opened.ok) return opened;
    }
    const after = { ...record, link: null };
    deps.imports.put(after);
    return ok(view(after));
  }

  async function create(owner: string, input: PreviewInput & { start: Start }): Promise<Outcome<{ import: ImportView; summary: Summary }>> {
    const understood = await preview(owner, input);
    if (!understood.ok) return understood;
    if (understood.value.state === "asks") return fail("Something in that calendar still has to be answered first. Look at it once more.");
    const { layout, summary } = understood.value;
    const link = input.source.kind === "link" ? input.source.url : null;
    const refusedStart = checkStart(input.start, layout.zone, link);
    if (refusedStart !== null) return fail(refusedStart);

    const fingerprint = createHash("sha256")
      .update(JSON.stringify([input.choices, link]))
      .update(input.source.kind === "file" ? input.source.bytes : "")
      .digest("hex");
    const before = deps.imports.list().filter((r) => r.owner === owner && calendarsOf(r).length > 0);
    const same = before.find((r) => r.fingerprint === fingerprint && r.createdAt > now() - SAME_AGAIN_MS);
    if (same) return ok({ import: view(same), summary });
    if (before.reduce((n, r) => n + r.bookings, summary.bookings) > MAX_BOOKINGS) {
      return fail(`One account can bring over ${MAX_BOOKINGS.toLocaleString("en")} bookings in all, and with this calendar it would be more.`);
    }

    const made = await makeCalendars(owner, layout);
    if (!made.ok) return made;
    const { calendarIds, parts, copies } = made.value;
    try {
      for (const { calendarId, targets } of copies) {
        const { refused } = await bringUpToDate(calendarId, targets, "remove");
        // Nobody can book here yet, so nothing can be in the way.
        if (refused > 0) throw new Error("deltat refused bookings on a new calendar");
      }
    } catch (err) {
      await discard(owner, calendarIds);
      throw err;
    }

    const record: ImportRecord = {
      id: randomUUID(),
      owner,
      createdAt: now(),
      name: layout.name,
      calendarIds,
      zone: layout.zone,
      by: layout.by,
      parts,
      wholeDays: input.choices.wholeDays ?? "close",
      csv: input.choices.csv,
      link,
      fingerprint,
      bookings: summary.bookings,
      unreadable: summary.unreadable.length,
      lastRead: { at: now(), problem: null },
    };
    // Written before the calendars stop being "loading": from then on only the import can open them.
    deps.imports.put(record);
    setGate(record, { why: "old calendar", until: input.start.when === "on" ? input.start.day : null });
    if (input.start.when !== "now") return ok({ import: view(record), summary });
    const opened = await open(record);
    return opened.ok ? ok({ import: opened.value, summary }) : opened;
  }

  /** Sort a newer reading into the calendars and tables there are, and say what that would change. */
  async function compare(record: ImportRecord, reading: SourceReading, gone: "remove" | "keep") {
    const at = now();
    const entries = reading.entries.filter((e) => e.end > at && (record.wholeDays === "close" || !e.wholeDay));
    // A calendar or table the owner has deleted since stays deleted.
    const calendars = calendarsOf(record).map((c) => ({
      calendarId: c.id,
      ids: record.parts.map((p) => p.resourceId).filter((id) => id === c.id || c.floor?.items.some((i) => i.id === id)),
    }));
    const present = (await Promise.all(calendars.map((c) => readPresent(copy, c.calendarId, c.ids)))).flat();
    const alive = record.parts.filter((p) => present.some((q) => q.resourceId === p.resourceId));
    const split = record.by === null ? { parts: [{ name: "", entries }], without: [] } : splitBy(entries, record.by);
    const known = new Set(record.parts.map((p) => sameName(p.label ?? "")));
    const before = whereBefore(present);
    const shared = await shareOut(
      {
        parts: alive.map((p) => ({ name: p.resourceId, entries: split.parts.find((s) => sameName(s.name) === sameName(p.label ?? ""))?.entries ?? [] })),
        without: split.without,
      },
      Math.max(1, ...present.map((p) => p.capacity)),
      { takenOn: (id) => present.find((p) => p.resourceId === id)?.own ?? [], givenBefore: before }
    );
    const entriesOn = new Map(shared.map((s) => [s.name, s.entries]));
    const changes: Change[] = await Promise.all(present.map((p) => planChange(p, entriesOn.get(p.resourceId) ?? [], gone)));
    const count = (of: (c: Change) => number) => changes.reduce((n, c) => n + of(c), 0);
    const difference: Difference = {
      add: count((c) => c.add.length),
      remove: count((c) => c.remove.length),
      unchanged: count((c) => c.unchanged),
      missing: count((c) => c.missing),
      clashes: changes.flatMap((c) => c.crowded.filter((x) => x.by === "booked here").map(({ entry }) => ({ when: sayWhen(entry.start, record.zone), title: entry.name ?? entry.title }))),
      newParts: split.parts.filter((s) => !known.has(sameName(s.name))).map((s) => s.name),
      unreadable: reading.unreadable,
    };
    const apply = async (): Promise<{ refused: number }> => {
      let refused = 0;
      for (const { calendarId, ids } of calendars) {
        refused += (await bringUpToDate(calendarId, ids.map((resourceId) => ({ resourceId, entries: entriesOn.get(resourceId) ?? [] })), gone)).refused;
      }
      return { refused };
    };
    return { difference, apply };
  }

  /** The newer calendar as this import reads it: with the answers its owner gave the first time. */
  async function readAgain(record: ImportRecord, source: Source): Promise<Read<SourceReading>> {
    const reading = await readFrom(source, { zone: record.zone, csv: record.csv }, null);
    if (!reading.ok) return reading;
    if (reading.value.kind === "table" && reading.value.asks.length > 0) return fail("That table is built differently from the one you gave us first. Export it the same way again.");
    return reading;
  }

  async function refresh(record: ImportRecord, source: Source, gone: "remove" | "keep", apply: boolean): Promise<Outcome<Difference>> {
    const reading = await readAgain(record, source);
    if (!reading.ok) return reading;
    const { difference, apply: carryOut } = await compare(record, reading.value, gone);
    if (difference.unchanged + difference.add > MAX_BOOKINGS) return fail(`That is more than ${MAX_BOOKINGS.toLocaleString("en")} bookings, the most one account can bring over.`);
    if (!apply) return ok(difference);
    const { refused } = await carryOut();
    if (refused > 0) return fail(`${refused} of the bookings no longer fit, because somebody booked here in the meantime. Do the same again to see which.`);
    deps.imports.put({ ...record, bookings: difference.unchanged + difference.add, unreadable: difference.unreadable.length, lastRead: { at: now(), problem: null } });
    return ok(difference);
  }

  /** Why nobody should trust this reading without a look, or null. A broken export must not put sold times on sale. */
  const suspicious = (record: ImportRecord, d: Difference): string | null => {
    const had = d.remove + d.unchanged;
    if (d.remove > 2 && d.remove > had / 2) return `Your old calendar suddenly has ${d.remove} of ${had} bookings fewer, so nothing was changed. Have a look, then read it again yourself.`;
    return d.unreadable.length > record.unreadable ? "Your old calendar has new entries that could not be read. Have a look before you open this one." : null;
  };

  /** The hourly reading. Whatever is wrong is kept for the owner to see, and the calendar stays closed. */
  async function readLink(record: ImportRecord, link: string): Promise<Outcome<null>> {
    const source = { kind: "link", url: link } as const;
    const outcome = await guarded(async (): Promise<Outcome<null>> => {
      const seen = await refresh(record, source, "remove", false);
      if (!seen.ok) return seen;
      const odd = suspicious(record, seen.value);
      if (odd !== null) return fail(odd);
      const done = await refresh(record, source, "remove", true);
      return done.ok ? ok(null) : done;
    }, "Your old calendar could not be read just now.");
    if (!outcome.ok) deps.imports.put({ ...(deps.imports.get(record.id) ?? record), lastRead: { at: now(), problem: outcome.error } });
    return outcome;
  }

  async function tickOne(id: string): Promise<void> {
    const record = deps.imports.get(id);
    if (!record) return;
    if (calendarsOf(record).length === 0) return deps.imports.delete(id);
    const waiting = waitingOf(record);
    if (record.link === null || waiting?.why !== "old calendar") return;
    const isDay = waiting.until !== null && today(now(), record.zone) >= waiting.until;
    if (!isDay && now() - record.lastRead.at < READ_EVERY_MS) return;
    const read = await readLink(record, record.link);
    if (isDay && read.ok) await open(deps.imports.get(id) ?? record);
  }

  return {
    preview: (owner, input) => limited(owner, NOT_READ, () => preview(owner, input)),
    create: (owner, input) => limited(owner, NOT_MADE, () => oneAtATime(owner, () => create(owner, input))),

    refresh: (owner, importId, { source, gone, apply }) =>
      limited(owner, NOT_FINISHED, () =>
        oneAtATime(importId, async () => {
          const record = mine(owner, importId);
          if (!record) return fail(NOT_YOURS);
          const from = source ?? (record.link === null ? null : ({ kind: "link", url: record.link } as const));
          return from === null ? fail("Give us the newer export of your old calendar: its file or its link.") : refresh(record, from, gone, apply);
        })
      ),

    setStart: (owner, importId, start) =>
      limited(owner, NOT_FINISHED, () =>
        oneAtATime(importId, async (): Promise<Outcome<ImportView>> => {
          const record = mine(owner, importId);
          if (!record) return fail(NOT_YOURS);
          if (waitingOf(record) === null) return fail("It is open already.");
          const refused = checkStart(start, record.zone, record.link);
          if (refused !== null) return fail(refused);
          if (start.when !== "now") {
            setGate(record, { why: "old calendar", until: start.when === "on" ? start.day : null });
            return ok(view(record));
          }
          if (record.link !== null) {
            const read = await readLink(record, record.link);
            if (!read.ok && !start.unread) return fail(`It stays closed. ${read.error}`);
          }
          return open(deps.imports.get(importId) ?? record);
        })
      ),

    undo: (owner, importId) =>
      guarded(
        () =>
          oneAtATime(importId, async (): Promise<Outcome<null>> => {
            const record = mine(owner, importId);
            if (!record) return fail(NOT_YOURS);
            const calendars = calendarsOf(record);
            if (calendars.some((c) => c.notOpenYet === null)) return fail("People can book on it already. Delete its calendars one by one if you no longer want them.");
            for (const { id } of calendars) {
              const removed = await takeAway(owner, id);
              if (!removed.ok) return removed;
            }
            deps.imports.delete(importId);
            return ok(null);
          }),
        NOT_FINISHED
      ),

    list: (owner) =>
      deps.imports
        .list()
        .filter((r) => r.owner === owner && calendarsOf(r).length > 0)
        .sort((a, b) => b.createdAt - a.createdAt)
        .map(view),

    async tick() {
      // One after the other: this runs beside people booking and is not in a hurry.
      for (const { id } of deps.imports.list()) {
        await oneAtATime(id, () => tickOne(id)).catch((err: unknown) => console.error("an import could not be read again:", err instanceof Error ? err.message : "unknown error"));
      }
    },

    async cleanUp() {
      const cutOff = deps.registry.list().filter((r) => r.notOpenYet?.why === "loading");
      for (const { id } of cutOff) {
        const owner = deps.registry.ownerOf(id);
        if (owner !== undefined) await discard(owner, [id]);
      }
      if (cutOff.length > 0) console.log(`removed ${cutOff.length} calendars of an import that was cut off`);
    },
  };
}
