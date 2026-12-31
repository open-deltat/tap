import { createHash, randomUUID } from "node:crypto";
import type { DeltaT } from "@open-deltat/client";
import { DetailsFull, type BookingDetailsStore } from "../booking-details";
import type { Outcome } from "../bookable-service";
import { calendarWrites, createCalendarWrites } from "../calendar-writes";
import { whileClosing } from "../closing";
import { collapseDisplayText } from "../display-text";
import { calendarsLeft, type MyCalendarsService } from "../my-calendars";
import { deleteOwnedCalendar, openOwnedCalendar } from "../owned-calendar-service";
import type { GuestNotes } from "../guest-mail";
import type { MeetingService } from "../meeting-request-service";
import type { RequestContact } from "../meeting-requests";
import { resourceIdsOf, type BookableRecord, type BookableRegistry } from "../public-bookables";
import type { PublicFetch } from "../public-fetch";
import type { Purchases } from "../purchase-service";
import type { RateLimiter } from "../rate-limit";
import { LIMITS } from "../site-limits";
import { notPlaced, readTaken, stillFree } from "./audit";
import { applyChanges, beforeOn, SAID_PARTS, closeLeftOpen, compare, entryIdOf, entryIn, inWords, keptTogether, keyOf, placesOf, planChange, readPresent, whereBefore, whoIs, type Before, type Said, type Target, type Wanted } from "./copy-bookings";
import { calendarUrl, readLink } from "./calendar-link";
import { firstWeeks, type FirstWeeks } from "./first-weeks";
import { shareOut, splitBy } from "./guess";
import { forgetText, type ImportRecord, type Imports } from "./imports";
import { readGivenTable, readSource, type SourceReading } from "./read-source";
import { applyOwnSettings, understandOwn } from "./own-export";
import { NAMED_IN, alsoTaken, sameName, tellRooms } from "./rooms";
import { FURTHEST_MS, FURTHEST_YEARS, Temporal, leftOutBecause, nameOf, sayDay, sayWhen, type NotUsed, type OldRows, type Read, type SourceEntry, type Unsure, type Window } from "./source";
import type { StillTaken } from "./still-taken";
import type { GivenTable } from "./strict-table";
import { TooMuchWork } from "./turns";
import { MAX_BOOKINGS, byTime, closedDays, entryLine, freeLines, isClock, listed, mentionLine, onlyUntil, repeatsAhead, roomlessLines, takenBy, understand, unsureLines, untilOf, whyNotPlaced, type Choices, type Layout, type Line, type Listed, type PlannedCalendar, type RoomlessLine, type Summary, type Understanding, type Until } from "./understand";
import type { Underway } from "./underway";
import { notBlocked, type FreeLine, type UnsureLine } from "./unsure";

// Bringing an old calendar over: read it, show what was understood, make the calendars with their
// bookings, and switch over.
//
// The rule behind all of it is that exactly one calendar takes bookings at any time. Until the owner
// switches, that is the old one, and ours stays closed. Switching over is a person looking at what
// changed there since the copy and saying yes to exactly that; nothing here opens by itself, and the
// server reads nothing on its own. Nothing is ever written to the old calendar.
//
// Making, opening and taking back an import touch one calendar after the other, and the process can die
// between any two. One write to the import's record decides each of them: before it, nothing has
// happened and what was made is removed; after it, `finish` does the rest. So there is never half an
// import, whoever goes on with it.

const DAY = 86_400_000;
/** The past shows when a place is really open; half a year covers a season. */
const LOOK_BACK_MS = 182 * DAY;
const LOOK_AHEAD_MS = 365 * DAY;
/** A copy this fresh is compared over the same period. An older one is written out for a full year again, unless its owner chose the day. */
const AHEAD_ENOUGH_MS = 330 * DAY;
const dateOf = (at: number): string => Temporal.Instant.fromEpochMilliseconds(at).toString().slice(0, 10);
/** An assistant that lost the answer asks again within minutes. A person who wants it twice waits longer or deletes the first. */
const SAME_AGAIN_MS = 10 * 60_000;
/** What entries that are not copied say has names in it. An owner who hasn't switched after this long brings a newer export anyway. */
const KEEP_TEXT_MS = 30 * DAY;

export type Source =
  | { readonly kind: "file"; readonly bytes: Uint8Array }
  | { readonly kind: "link"; readonly url: string }
  /** A table that its owner's assistant has read. */
  | { readonly kind: "given"; readonly table: GivenTable };

export interface ImportView {
  readonly id: string;
  readonly name: string;
  readonly zone: string;
  readonly calendars: readonly { readonly id: string; readonly name: string; readonly open: boolean }[];
  /** Tables of its plan, or 0 where people book the calendars themselves. */
  readonly tables: number;
  /** All of them. */
  readonly open: boolean;
  /** Its owner has said yes, and the calendars that are not open yet follow by themselves. */
  readonly opening: boolean;
  /** Where it can be read again from, as a host name only. */
  readonly readsFrom: string | null;
  readonly readAt: number;
  /** That in words, by the calendar's clock. Written here, because two browsers and this server each put a day and a time together differently. */
  readonly readAtSays: string;
  /** The last day repeating bookings were copied for, or null where nothing repeats. */
  readonly until: Until | null;
  /** The day on which what the entries say that were not copied is deleted, or that it is. Null where there is none. */
  readonly text: { readonly deleted: boolean; readonly on: string } | null;
}

/** A booking the old calendar no longer has. */
export interface GoneLine extends Line {
  readonly id: string;
  /** Whether its time stays taken here. */
  readonly choice: Look["gone"];
}

/** What the old calendar says now against what was copied from it. */
export interface Difference {
  /** `copy`: nothing newer was read, because its owner says nothing changed. */
  readonly from: Source["kind"] | "copy";
  readonly readAt: number;
  readonly unchanged: number;
  readonly added: Listed;
  /** `note` says where and when it was. */
  readonly moved: Listed;
  /** At the same time as before, with something else said about it. `note` says what. */
  readonly changed: Listed;
  /** Copied before, and no longer there. `note` says where the same name is new. */
  readonly gone: Listed<GoneLine>;
  /** Those that name no room, and where they are here. What the owner has seen before is left out once it is open. */
  readonly roomless: Listed<RoomlessLine>;
  /** At a time somebody has booked here. Both are sold, so the owner has to talk to one of them. */
  readonly clashes: Listed;
  /** At a time that something else in the old calendar has already. */
  readonly overlaps: Listed;
  readonly unsure: Listed<UnsureLine>;
  /** Marked as free there. Those that are new and over whole days have to be decided before it opens. */
  readonly free: readonly FreeLine[];
  /** Rows of a table that are over already. */
  readonly over: Listed;
  readonly cancelled: Listed;
  /** What else is in the newer file and is not copied. */
  readonly notUsed: readonly NotUsed[];
  readonly oldRows: OldRows | null;
  /** What was brought over, as it would be once this is carried out. */
  readonly firstWeeks: FirstWeeks;
  /** Rooms the old calendar didn't have at the copy, or calls differently now. `goesTo` is what the owner said about it, `maybe` what "Courts 1-3" looks like. */
  readonly rooms: readonly { readonly name: string; readonly bookings: Listed; readonly goesTo: readonly string[] | null; readonly maybe: readonly string[] | null }[];
  /** Rooms of the copy that the old calendar no longer names. */
  readonly roomsGone: readonly string[];
  /** The calendars or tables here that a room can go to. */
  readonly places: readonly { readonly id: string; readonly name: string }[];
  /** Whether saying yes opens it. It may be open already. */
  readonly opens: boolean;
  /** Repeating bookings are copied until this day. Null where nothing repeats. */
  readonly until: Until | null;
  /** Stands for everything that would be done, and for everything named above. Saying yes to it is saying yes to exactly this. */
  readonly seen: string;
}

export interface Look {
  /** A newer export or another link; null reads the link there is again. */
  readonly source: Source | null;
  /** The owner's word that nothing changed since the copy, for a file, or a link that no longer answers. */
  readonly nothingChanged: boolean;
  /** What happens to bookings the old calendar no longer has, and to single ones of them by their id. */
  readonly gone: "remove" | "keep";
  readonly goneEach?: Readonly<Record<string, "remove" | "keep">>;
  /** For an entry that names no room, by its id, the calendar or table it takes. */
  readonly roomFor?: Readonly<Record<string, string>>;
  /** For each new room the ids of the calendars or tables it takes. None leaves it out. */
  readonly rooms: Readonly<Record<string, readonly string[]>>;
  /** For each new entry over whole days that is marked as free, by its id, whether those days are closed. What was said at the copy is not asked again. */
  readonly freeDays: NonNullable<Choices["freeDays"]>;
  /** A later last day for repeating bookings than the copy had, or null to leave it. */
  readonly until: string | null;
}
/** The owner's yes. */
export interface Yes extends Look {
  readonly seen: string;
  /** How many entries they were told are not copied. Their times can be sold here, so one yes to everything is not enough. */
  readonly notCopied: number;
}

export type Switched = { readonly switched: true; readonly import: ImportView } | { readonly switched: false; readonly difference: Difference };

export interface ImportDeps {
  readonly dt: DeltaT;
  readonly registry: BookableRegistry;
  readonly details: BookingDetailsStore;
  readonly stillTaken: Pick<StillTaken, "after">;
  readonly calendars: Pick<MyCalendarsService, "create">;
  readonly meetings: Pick<MeetingService, "forgetCalendar">;
  readonly payments: Pick<Purchases, "refundCalendar" | "paidFor">;
  readonly mail: GuestNotes;
  readonly imports: Imports;
  readonly underway: Underway;
  readonly limiter: RateLimiter;
  /** Imports made in a day, for each owner. Reading and looking is `limiter`'s. */
  readonly perDay: RateLimiter;
  readonly fetchPublic: PublicFetch;
  readonly now?: () => number;
}

export interface PreviewInput {
  readonly source: Source;
  readonly choices: Choices;
  readonly browserZone: string | null;
}

type Contact = () => Promise<RequestContact | null>;

export interface ImportService {
  /** Whether calendars of this owner are being brought over right now, here or in another process. */
  isBusy(owner: string): boolean;
  /** What was understood, and nothing made. */
  preview(owner: string, input: PreviewInput): Promise<Outcome<Understanding>>;
  /** Make the calendars, closed. `contact` as in MyCalendarsService: where the owner hears about bookings made later. */
  create(owner: string, input: PreviewInput, contact?: Contact): Promise<Outcome<{ import: ImportView; summary: Summary }>>;
  /** Read the old calendar once more and say what changed. Nothing is written. */
  look(owner: string, importId: string, look: Look): Promise<Outcome<Difference>>;
  /** Carry out what was seen, and open. Where the old calendar changed since, it says what is different now and does nothing. */
  switchOver(owner: string, importId: string, yes: Yes): Promise<Outcome<Switched>>;
  /** Take back an import that is not open yet, with its calendars. */
  undo(owner: string, importId: string): Promise<Outcome<null>>;
  list(owner: string): ImportView[];
  /**
   * Go on with whatever a restart or an outage of deltat cut off, and delete what is kept too long. Every
   * few seconds, and safe beside another process that is still working on its own imports.
   */
  finish(): Promise<void>;
}

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });

const NOT_YOURS = "You have no import like that.";
const BAD_ZONE = "Use a place-based time zone such as Europe/Berlin.";
const TOO_SLOW = "That calendar takes too long to work out. Export a shorter period, or one calendar at a time.";
const NO_ROOM = "This server has no room for that many bookings right now, so none were copied. Export a shorter period, or ask whoever runs it for more room.";
const NO_SHARE = `One calendar can have ${LIMITS.recordsPerCalendar.toLocaleString("en")} bookings on this site, and one owner ${LIMITS.recordsPerOwner.toLocaleString("en")} on all calendars. With this it would be more, so none were copied. Export a shorter period, or delete a calendar you no longer need.`;
const NOT_READ = "Something broke while reading that calendar. Try again.";
const NOT_MADE = "Something broke on the way, and nothing was created. Try again.";
const NOT_FINISHED = "Something broke on the way. Nothing is lost: do the same again and it goes on where it stopped.";
const OPENS_BY_ITSELF = "Your yes is saved, and every booking is in. Something broke while opening, so the rest opens by itself, usually within a minute. There is nothing more to do: look again in a moment.";
const TOO_MANY = `One account can bring over ${MAX_BOOKINGS.toLocaleString("en")} bookings in all, and with this it would be more. Delete a calendar you brought over and no longer need, export a shorter period, or choose an earlier last day for repeating bookings.`;
const TOO_OFTEN = `One account can bring over ${LIMITS.importsPerDay} old calendars a day, and yours has. Try again tomorrow.`;
const BAD_UNTIL = "Repeating bookings can be copied for any day from today to a year ahead.";
const NO_LATER = "To copy repeating bookings for longer, give us an export of your old calendar again.";
const NO_OTHER_ROOM = "To put a booking into another room, give us your old calendar again as a file.";
const LINKED_TABLE = "That link gives a table and not a calendar. Download it, then bring it as a file or give it to your assistant.";
const SAYS_IT_ITSELF = "An export from Δt says all of that itself. Bring it over as it is, and change it afterwards.";
const NOT_OURS = "This was brought over from an export from Δt, so it can only be compared with a newer one of those.";
const NOT_FROM_OURS = "That is an export from Δt, and this was brought over from another calendar. Give us a newer export of that one.";
const NOT_SAID = "Say first whether everything from your old calendar is in the table. If not, write what is missing.";
const EARLIER_UNTIL = "Repeating bookings are copied for longer than that already. Pick a later day.";
const NOTHING_NEWER = "Give us a newer export of your old calendar, or say that nothing changed there since you exported it.";
const STILL_BUSY = "Something is still being done with your calendars. Try again in a minute.";
const OPENING = "It is opening, and people can book on it already or in a moment, so it can no longer be taken back. Delete its calendars one by one if you no longer want them.";
const OPEN = "People can book on it already. Delete its calendars one by one if you no longer want them.";
const ROOM_DELETED = "is for a calendar or table that you deleted here";
const ROOM_LEFT_OUT = "is for a room that you left out";
const ALL_DELETED = "was deleted here, with the bookings copied into it";

/** "“Doubles, 2 people” is now “Doubles, 4 people”" */
const whatChanged = (saidBefore: Said, saidAfter: Said): string => {
  const [before, after] = [inWords(saidBefore), inWords(saidAfter)];
  return SAID_PARTS.filter((part) => before[part] !== after[part])
    .map((part) => (before[part] === null ? `now also “${after[part]}”` : after[part] === null ? `no longer “${before[part]}”` : `“${before[part]}” is now “${after[part]}”`))
    .join(", ");
};

const fewOf = (names: readonly string[]): string => `${names.slice(0, 10).join(", ")}${names.length > 10 ? " and more" : ""}`;

/** The same for the same old calendar with the same answers. Of a link only the address is in it, not what it gives. */
const printOf = (answers: unknown, source: Source | null): string =>
  createHash("sha256")
    .update(JSON.stringify([answers, source?.kind === "link" ? source.url : null, source?.kind === "given" ? source.table : null]))
    .update(source?.kind === "file" ? source.bytes : "")
    .digest("hex");

const rememberFree = ({ id, wholeDay, choice, when, what, in: room, note }: FreeLine): ImportRecord["free"][number] => ({ id, wholeDay, choice, line: { when, what, in: room, note } });

export function createImportService(deps: ImportDeps): ImportService {
  const now = deps.now ?? Date.now;
  const copy = { dt: deps.dt, details: deps.details, now };
  const owned = { dt: deps.dt, registry: deps.registry, meetings: deps.meetings, payments: deps.payments, details: deps.details, mail: deps.mail, now };
  /** One change at a time for each owner, so that two together don't get past what one account may have. */
  const oneAtATime = createCalendarWrites();

  const yearAhead = (): string => dateOf(now() + LOOK_AHEAD_MS);
  const isPossible = (until: string): boolean => until >= dateOf(now()) && until <= yearAhead();
  /** Two days more than that, because which zone the day is in is only known once the calendar is read. */
  const windowUntil = (until: string): Window => ({ from: now() - LOOK_BACK_MS, now: now(), until: Date.parse(until) + 2 * DAY });

  async function readFrom(source: Source, window: Window, { zone, zones, notInTable = "" }: Pick<Choices, "zone" | "zones" | "notInTable">, browserZone: string | null): Promise<Read<SourceReading>> {
    const options = { window, zone: zone ?? null, fallback: browserZone ?? "UTC", zoneNames: zones };
    if (source.kind === "given") return readGivenTable(source.table, options);
    const bytes = source.kind === "file" ? ok(source.bytes) : await readLink(source.url, deps.fetchPublic);
    if (!bytes.ok) return bytes;
    const read = await readSource(bytes.value, options);
    if (!read.ok) return read;
    if (read.value.kind === "table") {
      // A link is read again without anybody there to say what is missing.
      if (source.kind === "link") return fail(LINKED_TABLE);
      const missing = notInTable.split("\n").map(collapseDisplayText).filter((line) => line !== "");
      return ok({ ...read.value, unsure: [...read.value.unsure, ...missing.map((what): Unsure => ({ what, at: null, problem: "is not in your table, as you told us", said: null, copied: false, room: null }))] });
    }
    const isFar = (e: SourceEntry) => e.end > now() + FURTHEST_MS;
    const far = read.value.entries.filter(isFar).map((e) => leftOutBecause(e, `is more than ${FURTHEST_YEARS} years ahead`));
    const free = read.value.free.map((f) => ({ ...f, days: f.days.filter((e) => !isFar(e)) }));
    return ok({ ...read.value, entries: read.value.entries.filter((e) => !isFar(e)), free, unsure: [...read.value.unsure, ...far] });
  }

  /** One answer for a file that is too much work, wherever it turned out to be. */
  const guarded = async <T>(work: () => Promise<Outcome<T>>, broken: string): Promise<Outcome<T>> =>
    work().catch((err: unknown) => {
      if (err instanceof TooMuchWork) return fail(TOO_SLOW);
      if (err instanceof DetailsFull) {
        // The site's limit is shared by all owners, so whoever runs it has to hear of it.
        console.error(`import refused: ${err.message}`);
        return fail(err.full === "site" ? NO_ROOM : NO_SHARE);
      }
      // Never the entry itself: it can hold somebody's name.
      console.error("import failed:", err instanceof Error ? err.message : "unknown error");
      return fail(broken);
    });

  /** For what reads a calendar: only so many an hour. */
  const limited = async <T>(owner: string, broken: string, work: () => Promise<Outcome<T>>): Promise<Outcome<T>> =>
    deps.limiter.check(owner).allowed ? guarded(work, broken) : fail("That was a lot of calendars in one hour. Try again later.");

  async function preview(owner: string, { source, choices, browserZone }: PreviewInput): Promise<Outcome<Understanding>> {
    if (![choices.zone ?? "UTC", ...Object.values(choices.zones ?? {})].every(isClock)) return fail(BAD_ZONE);
    if (choices.until !== undefined && !isPossible(choices.until)) return fail(BAD_UNTIL);
    const until = choices.until ?? yearAhead();
    const window = windowUntil(until);
    const reading = await readFrom(source, window, choices, browserZone);
    if (!reading.ok) return reading;
    const left = calendarsLeft(deps.registry, owner);
    if (reading.value.kind === "ours") {
      if (Object.values(choices).some((c) => c !== undefined)) return fail(SAYS_IT_ITSELF);
      return understandOwn(reading.value, { now: window.now, until, calendarsLeft: left });
    }
    return understand(reading.value, choices, { now: window.now, until, browserZone, calendarsLeft: left });
  }

  const calendarsOf = (record: ImportRecord): BookableRecord[] => record.calendarIds.flatMap((id) => deps.registry.authorizeOwner(id, record.owner) ?? []);
  /** Closed again to be given to somebody else (handover-service.ts), it has long been opened here. */
  const waits = ({ notOpenYet }: BookableRecord): boolean => notOpenYet !== null && notOpenYet !== "prepared";
  const isWaiting = (record: ImportRecord): boolean => calendarsOf(record).some(waits);

  function view(record: ImportRecord): ImportView {
    const calendars = calendarsOf(record);
    return {
      id: record.id,
      name: record.name,
      zone: record.zone,
      calendars: calendars.map(({ id, name, notOpenYet }) => ({ id, name, open: notOpenYet === null })),
      tables: calendars.reduce((n, c) => n + (c.floor?.items.length ?? 0), 0),
      open: !isWaiting(record),
      opening: record.doing === "opening" && isWaiting(record),
      readsFrom: record.link === null ? null : (calendarUrl(record.link)?.hostname ?? null),
      readAt: record.readAt,
      readAtSays: sayWhen({ start: record.readAt, end: null, wholeDay: false }, record.zone),
      until: record.repeats ? untilOf(record.until, record.zone) : null,
      text: record.unsure.length + record.free.filter((f) => f.line !== null).length > 0 ? { deleted: record.textDeleted, on: sayDay(record.createdAt + KEEP_TEXT_MS, record.zone) } : null,
    };
  }

  /**
   * The imports that still have a calendar. Those whose calendars are all deleted go, with the link in
   * them. One whose calendars are somebody else's by their ids is a mistake in the ids, so it stays for
   * when that is put right: without it, they could never be opened.
   */
  const alive = (): ImportRecord[] =>
    deps.imports.list().filter((record) => {
      if (calendarsOf(record).length > 0) return true;
      if (!record.calendarIds.some((id) => deps.registry.get(id))) deps.imports.delete(record.id);
      return false;
    });
  /** Not one that is being taken back: for its owner that one is gone. */
  const allOf = (owner: string): ImportRecord[] => alive().filter((r) => r.owner === owner && r.doing !== "undoing");
  const mine = (owner: string, id: string): ImportRecord | null => allOf(owner).find((r) => r.id === id) ?? null;

  /** How many copied bookings the store holds for an account, on whichever of its calendars. */
  const storedFor = async (owner: string): Promise<number> =>
    (await deps.details.forCalendars(deps.registry.listOwned(owner).flatMap(resourceIdsOf))).filter((d) => d.source === "import" && !d.oldEntry).length;

  const messageOf = (err: unknown): string => (err instanceof Error ? err.message : "unknown error");
  const discard = async (owner: string, ids: readonly string[]): Promise<void> => {
    for (const id of ids) {
      const gone = await deleteOwnedCalendar(owned, { id, owner });
      if (!gone.ok) throw new Error(gone.error);
    }
  };
  /** Nobody can see or book what is left, so whoever asked hears why nothing was made, and `finish` removes it. */
  const discardNowOrLater = (owner: string, ids: readonly string[]): Promise<void> =>
    discard(owner, ids).catch((err: unknown) => console.error("half an import could not be removed yet:", messageOf(err)));

  const calendarsLoading = (): BookableRecord[] => deps.registry.list().filter((r) => r.notOpenYet === "loading");

  /** Open every calendar of an import whose owner has said yes. */
  async function openAll(record: ImportRecord): Promise<Outcome<ImportRecord>> {
    for (const { id } of calendarsOf(record).filter(waits)) {
      const opened = await openOwnedCalendar(owned, { id, owner: record.owner });
      if (!opened.ok) return opened;
    }
    // Which free entries there were stays known without what they say, so that a later export shows only new ones.
    const opened: ImportRecord = { ...record, doing: null, link: null, unsure: [], guessed: [], free: record.free.map((f) => ({ ...f, line: null })), notInTable: undefined };
    deps.imports.put(opened);
    return ok(opened);
  }

  async function takeBack(record: ImportRecord): Promise<void> {
    await discard(record.owner, calendarsOf(record).map((c) => c.id));
    deps.imports.delete(record.id);
  }

  /** Finish what was cut off for one owner. Only while nothing else works on their imports: half a copy looks the same as one that is running. */
  async function settle(owner: string): Promise<void> {
    const records = alive().filter((r) => r.owner === owner);
    for (const record of records) {
      if (record.doing === "undoing") await takeBack(record);
      if (record.doing !== "opening") continue;
      const opened = await openAll(record);
      if (!opened.ok) console.error(`an import could not be opened yet (${record.id}): ${opened.error}`);
    }
    const isCopied = new Set(records.flatMap((r) => r.calendarIds));
    const loading = calendarsLoading().filter((c) => deps.registry.ownerOf(c.id) === owner);
    const [copied, cutOff] = [loading.filter((c) => isCopied.has(c.id)), loading.filter((c) => !isCopied.has(c.id))];
    copied.forEach((c) => deps.registry.updateOwned(c.id, owner, { notOpenYet: "old calendar" }));
    await discard(owner, cutOff.map((c) => c.id));
    if (cutOff.length > 0) console.log(`removed ${cutOff.length} calendars of an import that was cut off`);
  }

  /** For whatever makes, opens or deletes calendars. */
  const changing = <T>(owner: string, broken: string, work: () => Promise<Outcome<T>>): Promise<Outcome<T>> =>
    guarded(
      () =>
        oneAtATime(owner, async () => {
          if (!(await deps.underway.untilFree(owner))) return fail(STILL_BUSY);
          return deps.underway.during(owner, async () => {
            await settle(owner);
            return work();
          });
        }),
      broken
    );

  /** What has to be taken on each calendar or table, by its id. */
  type Owed = readonly { readonly calendarId: string; readonly on: ReadonlyMap<string, readonly SourceEntry[]> }[];

  /** The entries that deltat has no booking for, whatever the steps before believe they did. */
  async function missing(owed: Owed, by: ImportRecord["by"]): Promise<SourceEntry[]> {
    const lost = await Promise.all(
      owed.map(async ({ calendarId, on }) => {
        const taken = await readTaken(deps.dt, calendarId, [...on.keys()], now());
        return [...on].flatMap(([id, entries]) => {
          const there = taken.get(id);
          return there ? stillFree({ ...there, entries, placesOf: placesOf(by) }) : entries;
        });
      })
    );
    return lost.flat();
  }

  interface Made {
    readonly calendarIds: string[];
    readonly parts: ImportRecord["parts"];
    readonly copies: { readonly calendarId: string; readonly targets: Target[] }[];
  }

  async function makeCalendars(owner: string, layout: Layout, contact?: Contact): Promise<Outcome<Made>> {
    const made: { readonly id: string; readonly parts: readonly { readonly label: string | null; readonly target: Target }[] }[] = [];
    const makeOne = async ({ input, parts, own }: PlannedCalendar): Promise<Outcome<null>> => {
      const calendar = await deps.calendars.create(owner, { ...input, notOpenYet: "loading" }, contact);
      if (!calendar.ok) return calendar;
      const { id, floor } = calendar.value;
      const idOf = (table: string): string => {
        const item = floor?.items.find((i) => sameName(i.name) === sameName(table));
        if (!item) throw new Error("a table is missing on a new plan");
        return item.id;
      };
      made.push({ id, parts: parts.map((p) => ({ label: p.label, target: { resourceId: p.isTable ? idOf(p.name) : id, entries: p.entries, keep: new Map() } })) });
      return own ? applyOwnSettings({ dt: deps.dt, registry: deps.registry, now }, { id, owner }, own, idOf) : ok(null);
    };
    for (const planned of layout.calendars) {
      const done = await makeOne(planned);
      if (done.ok) continue;
      await discardNowOrLater(owner, made.map((m) => m.id));
      return layout.calendars.length > 1 ? fail(`“${collapseDisplayText(planned.input.name)}”: ${done.error}`) : done;
    }
    return ok({
      calendarIds: made.map((m) => m.id),
      parts: made.flatMap((m) => m.parts.map(({ label, target }) => ({ label, resourceIds: [target.resourceId] }))),
      copies: made.map((m) => ({ calendarId: m.id, targets: m.parts.map((p) => p.target) })),
    });
  }

  /** Make one calendar and its tables as the targets say. */
  async function bringUpToDate(calendarId: string, targets: readonly Target[], { by, ours = false }: Pick<ImportRecord, "by" | "ours">): Promise<{ refused: number }> {
    const ids = targets.map((t) => t.resourceId);
    const copying = deps.stillTaken.after(ids, () =>
      calendarWrites(calendarId, () =>
        whileClosing([calendarId, ...ids], async () => {
          const present = await readPresent(copy, calendarId, ids);
          const changes = await Promise.all(targets.map((t, i) => {
            const there = present[i];
            if (!there) throw new Error("a calendar went away meanwhile");
            return planChange(there, t, by);
          }));
          // Only our own export says that several tables were booked in one go. Elsewhere it can be a day off for all of them.
          return applyChanges(copy, calendarId, ours ? keptTogether(present, changes) : changes);
        })
      )
    );
    return copying.catch((err: unknown) => {
      maybeWide.ids?.add(calendarId);
      throw err;
    });
  }

  /** Calendars that a copy may have left open around the clock when it was cut off. Null until all were looked at once. */
  const maybeWide: { ids: Set<string> | null } = { ids: null };

  async function closeAllLeftOpen(records: readonly ImportRecord[]): Promise<void> {
    const ids = (maybeWide.ids ??= new Set(records.flatMap((r) => r.calendarIds)));
    for (const id of ids) {
      const owner = deps.registry.ownerOf(id);
      // While it is copied into, here or in another process, it is meant to be.
      if (owner !== undefined && deps.underway.isBusy(owner)) continue;
      try {
        // After whatever gives a time to an old entry just now, which opens it as wide.
        if (owner !== undefined) await deps.stillTaken.after([id], () => calendarWrites(id, () => closeLeftOpen(deps.dt, id)));
        ids.delete(id);
      } catch (err) {
        console.error(`could not look yet whether a calendar was left open too wide (${id}): ${messageOf(err)}`);
      }
    }
  }

  async function create(owner: string, input: PreviewInput, contact?: Contact): Promise<Outcome<{ import: ImportView; summary: Summary }>> {
    const understood = await preview(owner, input);
    if (!understood.ok) return understood;
    if (understood.value.state === "asks") return fail("Something in that calendar still has to be answered first. Look at it once more.");
    const { layout, summary } = understood.value;
    // An assistant accounts for every row by its number instead.
    if (input.source.kind === "file" && summary.kind === "table" && input.choices.notInTable === undefined) return fail(NOT_SAID);
    const link = input.source.kind === "link" ? input.source.url : null;

    const fingerprint = printOf(input.choices, input.source);
    const same = allOf(owner).find((r) => r.fingerprint === fingerprint && r.createdAt > now() - SAME_AGAIN_MS);
    if (same) return ok({ import: view(same), summary });
    if ((await storedFor(owner)) + layout.writes > MAX_BOOKINGS) return fail(TOO_MANY);

    // Also what is taken back or fails: each writes thousands of rows, whatever becomes of them.
    if (!deps.perDay.check(owner).allowed) return fail(TOO_OFTEN);

    const made = await makeCalendars(owner, layout, contact);
    if (!made.ok) return made;
    const { calendarIds, parts, copies } = made.value;
    try {
      for (const { calendarId, targets } of copies) {
        const { refused } = await bringUpToDate(calendarId, targets, { by: layout.by, ours: summary.kind === "ours" });
        // Nobody can book here yet, so nothing can be in the way.
        if (refused > 0) throw new Error("deltat refused bookings on a new calendar");
      }
      const lost = await missing(copies.map((c) => ({ calendarId: c.calendarId, on: new Map(c.targets.map((t) => [t.resourceId, t.entries])) })), layout.by);
      if (lost.length > 0) throw new Error(`${lost.length} entries were not copied, and nothing said so`);
      // Another process can have taken this one for dead.
      if (calendarIds.some((id) => deps.registry.authorizeOwner(id, owner) === undefined)) throw new Error("a calendar went away meanwhile");
    } catch (err) {
      await discardNowOrLater(owner, calendarIds.filter((id) => deps.registry.authorizeOwner(id, owner)));
      throw err;
    }

    const record: ImportRecord = {
      id: randomUUID(),
      owner,
      createdAt: now(),
      name: layout.name,
      calendarIds,
      doing: null,
      saidYesTo: null,
      zone: layout.zone,
      by: layout.by,
      parts,
      wholeDays: input.choices.wholeDays ?? "close",
      zones: input.choices.zones,
      together: input.choices.together,
      notInTable: input.choices.notInTable,
      ours: summary.kind === "ours",
      link,
      fingerprint,
      until: layout.until,
      repeats: summary.until !== null,
      untilChosen: input.choices.until !== undefined,
      readAt: now(),
      oldRows: summary.oldRows,
      unsure: [...summary.unsure.lines],
      free: summary.free.map(rememberFree),
      guessed: [...layout.guessed],
      textDeleted: false,
    };
    // From here on it exists, all of it. What is still "loading" after a restart, `settle` finds in it.
    deps.imports.put(record);
    calendarIds.forEach((id) => deps.registry.updateOwned(id, owner, { notOpenYet: "old calendar" }));
    return ok({ import: view(record), summary });
  }

  /** The newer calendar as this import reads it: with the answers its owner gave the first time. Null where there is none and they say nothing changed. */
  async function readAgain(record: ImportRecord, { source, nothingChanged }: Look, until: string): Promise<Outcome<{ from: Difference["from"]; reading: SourceReading | null }>> {
    const from: Source | null = source ?? (record.link === null ? null : { kind: "link", url: record.link });
    if (from === null) return nothingChanged ? ok({ from: "copy", reading: null }) : fail(NOTHING_NEWER);
    const read = await readFrom(from, windowUntil(until), record, null);
    if (!read.ok) return source === null && nothingChanged ? ok({ from: "copy", reading: null }) : read;
    const isOurs = read.value.kind === "ours";
    if (isOurs !== (record.ours ?? false)) return fail(isOurs ? NOT_FROM_OURS : NOT_OURS);
    if (read.value.kind === "table" && record.by !== null) {
      if (record.by !== "room") return fail("This was brought over from a calendar file, so it can only be compared with a newer export of that, or with its link.");
      if (read.value.entries.some((e) => e.labels.room === undefined)) return fail("That table doesn’t say which room each booking is for, and your bookings here are told apart by room. Fill in the column room.");
    }
    return ok({ from: from.kind, reading: read.value });
  }

  interface Plan {
    readonly difference: Difference;
    readonly copies: readonly { readonly calendarId: string; readonly targets: readonly Target[] }[];
    /** What has to be taken once this is carried out. Nothing where nothing newer was read. */
    readonly owed: Owed;
    /** The record once this is carried out. */
    readonly after: ImportRecord;
    /** Bookings the store holds more afterwards. */
    readonly grows: number;
  }

  /** What the old calendar says now, sorted into the calendars and tables there are. */
  async function plan(record: ImportRecord, look: Look): Promise<Outcome<Plan>> {
    if (look.until !== null && !isPossible(look.until)) return fail(BAD_UNTIL);
    if (look.until !== null && look.until < record.until) return fail(EARLIER_UNTIL);
    const isEnough = record.untilChosen || record.until > dateOf(now() + AHEAD_ENOUGH_MS);
    // Nothing is written out any further where nothing is read.
    const until = look.until ?? (isEnough || look.nothingChanged ? record.until : yearAhead());
    const read = await readAgain(record, look, until);
    if (!read.ok) return read;
    const { from, reading } = read.value;
    if (reading === null && until !== record.until) return fail(NO_LATER);
    if (reading === null && Object.keys(look.roomFor ?? {}).length > 0) return fail(NO_OTHER_ROOM);

    // A calendar or table the owner has deleted since stays deleted.
    const wanted = new Set(record.parts.flatMap((p) => p.resourceIds));
    const calendars = calendarsOf(record).map((c) => ({ calendar: c, places: [{ id: c.id, name: c.name }, ...(c.floor?.items ?? [])].filter((p) => wanted.has(p.id)).map(({ id, name }) => ({ id, name })) }));
    const places = calendars.flatMap((c) => c.places);
    const nameHere = new Map(places.map((p) => [p.id, p.name]));
    if ([...Object.values(look.rooms).flat(), ...Object.values(look.roomFor ?? {})].some((id) => !nameHere.has(id))) return fail("Only the calendars or tables of this import can be picked for a room.");
    const present = (await Promise.all(calendars.map((c) => readPresent(copy, c.calendar.id, c.places.map((p) => p.id))))).flat();

    const labels = new Map(record.parts.map((p) => [sameName(p.label ?? ""), p]));
    const repeats = reading === null ? record.repeats : repeatsAhead(reading.entries, now());
    // What was said at the copy stands. Only an entry that is new, or says something else now, is asked about again.
    const chosen = { ...look.freeDays, ...Object.fromEntries(record.free.flatMap((f) => (f.choice === null ? [] : [[f.id, f.choice]]))) };
    const free: FreeLine[] =
      reading === null
        ? record.free.flatMap(({ id, wholeDay, choice, line }) => (line === null ? [] : [{ ...line, id, wholeDay, choice, isNew: false }]))
        : freeLines(reading.free, chosen, record.zone, new Set(record.free.map((f) => f.id)));
    const taken = (reading?.entries ?? []).filter((e) => record.wholeDays === "close" || !e.wholeDay);
    const current = onlyUntil([...taken, ...closedDays(reading?.free ?? [], chosen)], until, record.zone).filter((e) => e.end > now());
    // In a table and in our own export every room is one room by its form.
    const isTable = reading !== null && reading.kind !== "calendar";
    const roomsBefore = record.parts.flatMap((p) => p.label ?? []);
    const answers = record.together ?? {};
    const told = isTable ? { entries: current, unclear: [] } : tellRooms(current, record.by ?? "room", { together: answers, known: roomsBefore });
    const { entries, unclear } =
      record.by === null || isTable
        ? { ...told, unclear: [] }
        : alsoTaken(told.entries, record.by, { together: answers, rooms: [...roomsBefore, ...splitBy(told.entries, record.by).parts.map((p) => p.name)] });
    const split = record.by === null ? { parts: [{ name: "", entries }], without: [] } : splitBy(entries, record.by);
    const answered = new Map(Object.entries(look.rooms).map(([name, ids]) => [sameName(name), [...ids]]));
    const takes = (name: string): readonly string[] | null => labels.get(sameName(name))?.resourceIds ?? answered.get(sameName(name)) ?? null;
    const picked = (entry: SourceEntry): string | undefined => look.roomFor?.[entryIdOf(entry)];
    const hadBefore = whereBefore(present);
    const shared = await shareOut(
      { parts: places.map((p) => ({ name: p.id, entries: split.parts.filter((s) => takes(s.name)?.includes(p.id)).flatMap((s) => s.entries) })), without: split.without },
      Math.max(1, ...present.map((p) => p.capacity)),
      { takenOn: (id) => present.find((p) => p.resourceId === id)?.own ?? [], givenBefore: (entry) => picked(entry) ?? hadBefore(entry) }
    );
    const entriesOn = new Map(shared.map((s) => [s.name, s.entries]));
    // Where its owner hasn't seen yet which room an entry got, or is picking one right now.
    const guessedBefore = new Set(record.guessed);
    const nameless = new Set(split.without.filter((e) => !e.wholeDay));
    const isToSay = (e: SourceEntry): boolean => nameless.has(e) && (picked(e) !== undefined || hadBefore(e) === undefined || guessedBefore.has(keyOf(e)));
    const roomless = shared.flatMap((s) => s.entries.filter(isToSay).map((entry) => ({ entry, on: s.name })));

    // Whatever is on none of the calendars has to be named, also where nobody thought of a reason. A room
    // that is new is asked about, with all of its entries.
    const nowhere = split.parts.filter((s) => !takes(s.name)?.some((id) => nameHere.has(id)));
    const withoutCalendar = nowhere.flatMap((s) => {
      const ids = takes(s.name);
      return ids === null ? [] : s.entries.map((e) => leftOutBecause(e, ids.length === 0 ? ROOM_LEFT_OUT : ROOM_DELETED, s.name));
    });
    const everyEntry = onlyUntil([...(reading?.entries ?? []), ...closedDays(reading?.free ?? [], chosen)], until, record.zone).filter((e) => e.end > now());
    const apart = notPlaced(everyEntry, [...[...entriesOn.values()].flat(), ...nowhere.flatMap((s) => s.entries)]).map((e) => leftOutBecause(e, whyNotPlaced(e, record.wholeDays)));

    // By what each says itself as well, and not only by where it was sorted to above.
    const owedOn = new Map(places.map((p) => [p.id, [...(entriesOn.get(p.id) ?? [])]]));
    const { by } = record;
    if (by !== null) {
      for (const e of current) {
        const rooms = (e.labels[by] ?? []).filter((room) => answers[room] === undefined);
        rooms.flatMap((room) => labels.get(sameName(room))?.resourceIds ?? []).forEach((id) => owedOn.get(id)?.push(e));
      }
    }

    // Without a newer reading everything stays as it is.
    const choiceFor = (b: Before): Look["gone"] => look.goneEach?.[b.key] ?? look.gone;
    const compared = reading === null ? null : compare(present, (id) => entriesOn.get(id) ?? [], (b) => choiceFor(b) === "keep");
    const targets = compared?.targets ?? [];
    const changes = await Promise.all(
      targets.map((t, i) => {
        const there = present[i];
        if (!there) throw new Error("a target without its calendar");
        return planChange(there, t, record.by);
      })
    );

    const { zone } = record;
    const afterwards = present.map((p, i) => {
      const target = targets[i];
      const stays = target ? beforeOn(p).filter((b) => b.ids.some((id) => target.keep.has(id))) : beforeOn(p);
      const taken = [...(target?.entries ?? []).map(takenBy), ...stays.map(({ start, end, name }) => ({ start, end, what: name }))];
      return { name: places.length > 1 ? (nameHere.get(p.resourceId) ?? null) : null, taken };
    });
    const inHere = (resourceId: string): string | null => (places.length > 1 ? (nameHere.get(resourceId) ?? null) : null);
    const spot = (entry: SourceEntry, resourceId: string) => `${resourceId} ${entry.uid} ${entry.start} ${entry.end}`;
    const placed = new Set(changes.flatMap((c) => c.placed.map((entry) => spot(entry, c.resourceId))));
    const unchanged = new Set(compared?.unchanged.map((w) => spot(w.entry, w.resourceId)));
    // An export that numbers its bookings by what they say can't tell that one was moved. One name that
    // is gone once and new once is said to its owner, and who it is only they know.
    const goneOnce = [...Map.groupBy(compared?.gone ?? [], (b) => b.key).values()];
    const newOnce = [...Map.groupBy(compared?.added ?? [], (w) => w.key).values()];
    const mayHaveMoved = new Map(
      [...Map.groupBy(goneOnce, ([b]) => b?.name)].flatMap(([name, [first, second]]) => {
        const [to, other] = newOnce.filter(([w]) => w && whoIs(w.entry) === name);
        const [from, now] = [first?.[0], to?.[0]];
        return from && now && !second && !other ? [[from.key, { from, now }] as const] : [];
      })
    );
    const mayComeFrom = new Map([...mayHaveMoved.values()].map(({ from, now }) => [now.key, from]));
    const roomNote = (w: Wanted): string | null => {
      const from = mayComeFrom.get(w.key);
      if (from) return `the same name is gone on ${sayWhen({ ...from, wholeDay: false }, zone)}, so it may have been moved`;
      return nameless.has(w.entry) && picked(w.entry) === undefined && places.length > 1 ? "doesn’t say which room, so it got one that is free" : null;
    };
    const crowded = changes.flatMap((c) => c.crowded.map((x) => ({ ...x, resourceId: c.resourceId }))).sort(byTime);
    const lines = {
      // One that found no room at all is under the overlaps or the clashes.
      added: (compared?.added ?? [])
        .filter((w) => placed.has(spot(w.entry, w.resourceId)))
        .sort(byTime)
        .map((w) => entryLine(w.entry, zone, { in: inHere(w.resourceId), note: roomNote(w) })),
      moved: [...(compared?.moved ?? [])].sort((a, b) => byTime(a.to, b.to)).map(({ from: b, to: w }) => {
        const [before, after] = [inHere(b.resourceId), inHere(w.resourceId)];
        return entryLine(w.entry, zone, { in: after, note: `was ${sayWhen({ ...b, wholeDay: false }, zone)}${before === after ? "" : `, ${before}`}` });
      }),
      changed: changes
        .flatMap((c) => c.update.map((u) => ({ ...u, resourceId: c.resourceId })))
        .sort(byTime)
        .map((u) => entryLine(u.entry, zone, { in: inHere(u.resourceId), note: whatChanged(u.before, u.after) })),
      gone: goneOnce
        .flatMap(([b, ...others]) => (b ? [{ b, rooms: [b, ...others].flatMap((o) => inHere(o.resourceId) ?? []) }] : []))
        .sort((x, y) => x.b.start - y.b.start)
        .map(({ b, rooms }): GoneLine => {
          const moved = mayHaveMoved.get(b.key);
          return { when: sayWhen({ ...b, wholeDay: false }, zone), what: b.name, in: rooms.length > 0 ? rooms.join(", ") : null, note: moved ? `the same name is new on ${sayWhen(moved.now.entry, zone)}, so it may have been moved` : null, id: b.key, choice: choiceFor(b) };
        }),
      roomless: roomlessLines(
        reading === null
          ? present.flatMap((p) => beforeOn(p).filter((b) => guessedBefore.has(b.key)).map((b) => ({ id: entryIn(b.key), start: b.start, end: b.end, what: b.name, goesTo: p.resourceId, in: nameHere.get(p.resourceId) ?? "" })))
          : roomless.map(({ entry, on }) => ({ ...takenBy(entry), id: entryIdOf(entry), goesTo: on, in: nameHere.get(on) ?? "" })),
        zone
      ),
      clashes: crowded.filter((x) => x.by === "booked here").map((x) => entryLine(x.entry, zone, { in: inHere(x.resourceId) })),
      overlaps: crowded.filter((x) => x.by === "old calendar" && !unchanged.has(spot(x.entry, x.resourceId))).map((x) => entryLine(x.entry, zone, { in: inHere(x.resourceId) })),
      unsure:
        reading === null
          ? [
              ...record.parts
                .filter((p) => p.resourceIds.length > 0 && !p.resourceIds.some((id) => nameHere.has(id)))
                .map((p): UnsureLine => ({ when: null, what: p.label ?? record.name, in: null, note: null, reason: ALL_DELETED, copied: false, day: null })),
              ...record.unsure,
            ]
          : [
              ...unsureLines([...reading.unsure, ...withoutCalendar, ...apart], zone),
              // Told apart by room, such a cell is a new room and asked about there.
              ...(record.by === null && present.some((p) => p.capacity > 1)
                ? told.unclear.flatMap(({ cell }) =>
                    told.entries
                      .filter((e) => e.labels.room?.includes(cell))
                      .map((e): UnsureLine => ({ ...entryLine(e, zone, { in: cell }), reason: "is for a room we don’t know. If that is several, only one place is taken here", copied: true, day: sayDay(e.start, zone) }))
                  )
                : []),
              ...unclear.flatMap(({ cell }) =>
                current
                  .filter((e) => NAMED_IN.some((kind) => kind !== record.by && e.labels[kind]?.includes(cell)))
                  .map((e): UnsureLine => ({ ...entryLine(e, zone, { in: cell }), reason: "names something that could be other calendars here, and only takes the one it is in", copied: true, day: sayDay(e.start, zone) }))
              ),
            ],
      free,
    };
    const newRooms = split.parts.filter((s) => !labels.has(sameName(s.name)));
    /** "Courts 1-3" as the calendars here that it names, where it names nothing else. */
    const maybe = new Map(
      told.unclear.map(({ cell, offers }) => {
        const ids = offers[0]?.map((part) => labels.get(sameName(part))?.resourceIds ?? []) ?? [];
        return [sameName(cell), ids.length > 0 && ids.every((i) => i.length > 0) ? [...new Set(ids.flat())] : null];
      })
    );
    const rooms = newRooms.map((s) => ({
      name: s.name,
      bookings: listed([...s.entries].sort((a, b) => a.start - b.start).map((e) => entryLine(e, zone))),
      goesTo: answered.get(sameName(s.name)) ?? null,
      maybe: maybe.get(sameName(s.name)) ?? null,
    }));
    const named = new Set(split.parts.map((s) => sameName(s.name)));
    const lost = new Set(compared?.gone.map((b) => b.resourceId));
    const roomsGone = reading === null || record.by === null ? [] : record.parts.filter((p) => p.label !== null && !named.has(sameName(p.label)) && p.resourceIds.some((id) => lost.has(id))).map((p) => p.label ?? "");

    // From what would be done, not only from the lines about it: a line can leave something out, and the
    // yes would then cover it unseen. New ones without their ids, because some calendars number their
    // entries afresh on every reading, and nobody could ever say yes to one of those.
    const said = [
      from,
      look.gone,
      until,
      changes.map(({ resourceId, add, remember, update, remove, forget, crowded: full }) => [
        resourceId,
        add.map(({ start, end, said: s }) => JSON.stringify([start, end, s.name, s.email, s.note])).sort(),
        remember.map(({ said: s, oldEntry: e }) => JSON.stringify([e.start, e.end, e.places, e.lacks, s.name, s.email, s.note])).sort(),
        update.map(({ ids, after: s }) => [ids, s.name, s.email, s.note]),
        [...remove.map((b) => b.id), ...forget],
        full.map(({ entry, by }) => JSON.stringify([entry.start, entry.end, nameOf(entry), by])).sort(),
      ]),
      compared?.gone.map((b) => b.ids),
      newRooms.map((s) => [s.name, answered.get(sameName(s.name)) ?? null, s.entries.map((e) => JSON.stringify({ ...e, uid: null })).sort()]),
      roomsGone,
      reading?.unsure ?? record.unsure,
      reading?.oldRows ?? null,
      lines,
    ];
    const seen = createHash("sha256").update(JSON.stringify(said)).digest("hex").slice(0, 24);
    const difference: Difference = {
      from,
      readAt: reading === null ? record.readAt : now(),
      unchanged: compared?.unchanged.length ?? present.flatMap(beforeOn).length,
      added: listed(lines.added),
      moved: listed(lines.moved),
      changed: listed(lines.changed),
      gone: { count: lines.gone.length, lines: lines.gone },
      roomless: { count: lines.roomless.length, lines: lines.roomless },
      clashes: listed(lines.clashes),
      overlaps: listed(lines.overlaps),
      unsure: { count: lines.unsure.length, lines: lines.unsure },
      free,
      over: listed((reading?.leftOut.over ?? []).map((m) => mentionLine(m, zone))),
      cancelled: listed((reading?.leftOut.cancelled ?? []).map((m) => mentionLine(m, zone))),
      notUsed: reading?.notUsed ?? [],
      oldRows: reading === null ? record.oldRows : (reading.oldRows ?? null),
      firstWeeks: firstWeeks(afterwards, zone, now()),
      rooms,
      roomsGone,
      places,
      opens: isWaiting(record),
      until: repeats ? untilOf(until, zone) : null,
      seen,
    };
    const onPlace = new Map(targets.map((t) => [t.resourceId, t]));
    return ok({
      difference,
      copies: reading === null ? [] : calendars.map((c) => ({ calendarId: c.calendar.id, targets: c.places.flatMap((p) => onPlace.get(p.id) ?? []) })),
      owed: reading === null ? [] : calendars.map((c) => ({ calendarId: c.calendar.id, on: new Map(c.places.map((p) => [p.id, owedOn.get(p.id) ?? []])) })),
      after: {
        ...record,
        oldRows: difference.oldRows,
        parts: [...record.parts, ...rooms.map((r) => ({ label: r.name, resourceIds: [...(r.goesTo ?? [])] }))],
        free: reading === null ? record.free : free.map(rememberFree),
        until,
        repeats,
        untilChosen: record.untilChosen || look.until !== null,
        readAt: difference.readAt,
        guessed: reading === null ? record.guessed : roomless.filter(({ entry }) => picked(entry) === undefined).map(({ entry }) => keyOf(entry)),
      },
      grows: changes.reduce((n, c) => n + c.add.length - c.remove.length, 0),
    });
  }

  async function planFor(owner: string, importId: string, look: Look): Promise<Outcome<Plan>> {
    const record = mine(owner, importId);
    if (!record) return fail(NOT_YOURS);
    const planned = await plan(record, look);
    if (!planned.ok) return planned;
    return planned.value.grows > 0 && (await storedFor(owner)) + planned.value.grows > MAX_BOOKINGS ? fail(TOO_MANY) : planned;
  }

  async function switchOver(owner: string, importId: string, yes: Yes): Promise<Outcome<Switched>> {
    const known = mine(owner, importId);
    const { source, ...answers } = yes;
    const thisYes = printOf(answers, source);
    // Only with the same old calendar: a newer one can have bookings that are not here yet. What a link gives now, only reading it tells.
    if (known?.saidYesTo === thisYes && !isWaiting(known) && source?.kind !== "link") return ok({ switched: true, import: view(known) });
    const planned = await planFor(owner, importId, yes);
    if (!planned.ok) return planned;
    const { difference, copies, owed, after } = planned.value;
    if (difference.seen !== yes.seen) return ok({ switched: false, difference });
    const undecided = difference.free.filter((f) => f.wholeDay && f.choice === null);
    if (undecided.length > 0) return fail(`Say first whether these days stay closed: ${fewOf(undecided.map((f) => `“${f.what}”, ${f.when}`))}.`);
    const left = notBlocked(difference.unsure.lines, difference.free);
    if (left !== yes.notCopied) return fail(`${left.toLocaleString("en")} ${left === 1 ? "entry of your old calendar is" : "entries of your old calendar are"} not copied, so those times can be booked here. Say that you have seen that number first.`);
    const open = difference.rooms.filter((r) => r.goesTo === null).map((r) => r.name);
    if (open.length > 0) return fail(`Say first which calendar here these are: ${fewOf(open)}.`);

    let refused = 0;
    for (const { calendarId, targets } of copies) refused += (await bringUpToDate(calendarId, targets, after)).refused;
    if (refused > 0) return fail(`${refused} of the bookings no longer fit, because somebody booked here in the meantime. Look at the changes once more.`);
    const lost = await missing(owed, after.by);
    if (lost.length > 0) {
      console.error(`an import stays closed (${after.id}): ${lost.length} entries are neither taken nor named`);
      return fail(`${lost.length.toLocaleString("en")} ${lost.length === 1 ? "entry of your old calendar is" : "entries of your old calendar are"} neither taken here nor in the list you saw, so nothing opens: ${fewOf(lost.map((e) => `“${nameOf(e)}”, ${sayWhen(e, after.zone)}`))}. Look at the changes once more.`);
    }
    // The yes. Whatever happens from here on, every one of its calendars opens.
    const yesSaid: ImportRecord = { ...after, doing: "opening", saidYesTo: thisYes };
    deps.imports.put(yesSaid);
    const opened = await openAll(yesSaid).catch((err: unknown) => fail(messageOf(err)));
    if (opened.ok) return ok({ switched: true, import: view(opened.value) });
    console.error(`an import could not be opened yet (${after.id}): ${opened.error}`);
    return fail(OPENS_BY_ITSELF);
  }

  /** `known` is the import as it was when they asked. If a restart had cut it off, it may be taken back by now. */
  async function undo(owner: string, known: ImportRecord): Promise<Outcome<null>> {
    const record = mine(owner, known.id);
    if (!record) return ok(null);
    if (!calendarsOf(record).every(waits)) return fail(OPEN);
    const goes: ImportRecord = { ...record, doing: "undoing" };
    deps.imports.put(goes);
    // What is left goes by itself, and for its owner it is gone from here on.
    await takeBack(goes).catch((err: unknown) => console.error(`an import could not be taken back yet (${record.id}): ${messageOf(err)}`));
    return ok(null);
  }

  return {
    isBusy: deps.underway.isBusy,
    preview: (owner, input) => limited(owner, NOT_READ, () => preview(owner, input)),
    create: (owner, input, contact) => limited(owner, NOT_MADE, () => changing(owner, NOT_MADE, () => create(owner, input, contact))),
    look: (owner, importId, look) =>
      limited(owner, NOT_READ, async () => {
        // Compared with calendars that are all open, and not with some that are.
        if (mine(owner, importId)?.doing === "opening") {
          const finished = await changing(owner, NOT_FINISHED, async () => ok(null));
          if (!finished.ok) return finished;
        }
        const planned = await planFor(owner, importId, look);
        return planned.ok ? ok(planned.value.difference) : planned;
      }),
    switchOver: (owner, importId, yes) => limited(owner, NOT_FINISHED, () => changing(owner, NOT_FINISHED, () => switchOver(owner, importId, yes))),

    async undo(owner, importId) {
      const record = alive().find((r) => r.id === importId && r.owner === owner);
      if (!record) return fail(NOT_YOURS);
      if (record.doing === "opening") return fail(OPENING);
      return changing(owner, NOT_FINISHED, () => undo(owner, record));
    },

    list: (owner) => allOf(owner).sort((a, b) => b.createdAt - a.createdAt).map(view),

    async finish() {
      const records = alive();
      for (const record of records) {
        if (!record.textDeleted && record.createdAt < now() - KEEP_TEXT_MS && isWaiting(record) && !deps.underway.isBusy(record.owner)) deps.imports.put(forgetText(record));
      }
      const owners = new Set([...records.filter((r) => r.doing !== null).map((r) => r.owner), ...calendarsLoading().flatMap((c) => deps.registry.ownerOf(c.id) ?? [])]);
      // Side by side, so that one that gets no answer from deltat keeps nobody else's waiting.
      await Promise.all(
        [...owners]
          .filter((owner) => !deps.underway.isBusy(owner))
          .map(async (owner) => {
            const done = await changing(owner, NOT_FINISHED, async () => ok(null));
            if (!done.ok) console.error("an import that was cut off could not be finished yet, and is tried again");
          })
      );
      await closeAllLeftOpen(records);
    },
  };
}
