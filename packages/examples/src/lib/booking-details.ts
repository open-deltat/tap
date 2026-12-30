import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { StoredAnswers, type Answer } from "./booking-questions";
import { StoredCancelRule, type CancelRule } from "./booking-rules";
import { sharedRows } from "./shared-rows";

/**
 * Who booked: account, name, email, note and what they answered to the owner's questions, kept by the app against the kernel's booking id.
 *
 * deltat is a timeline database and holds time only (NOT-02, GAP-02). A booking's kernel label is an
 * opaque reference (`opaqueRef`), never a person's name, so the WAL holds nothing to erase. These
 * rows are the one place the person is written.
 *
 * - Write order: the kernel booking first (it can refuse), then this row. A row whose booking the
 *   kernel no longer has (cancelled, collected, or never landed) is hidden on read, because readers
 *   join from the kernel's bookings, and is removed by `sweep` (start-up and daily, demo/server.ts).
 * - Erase (a data-subject request, or an owner's cancel): `erase({ bookingId })` or
 *   `erase({ email })` deletes the rows outright. The kernel booking, being time only, needs nothing.
 *   Meeting requests keep the requester's contact and answers in their own store (`MeetingRequestStore.erase`),
 *   a message that waits to be sent has the address too (`GuestMail.erase`, guest-mail.ts), and an old
 *   calendar that is not switched over yet has the entries that were not copied (`Imports.erase`,
 *   import/imports.ts, which also finds a name); erase it there as well.
 * - Bookings made before this store existed have the name in their label. `whoBooked` reads it as a
 *   fallback marked `legacy`; the WAL is not rewritten.
 *
 * Async throughout, so a Postgres implementation can replace this JSON file without any caller
 * changing. Today: one file, one process, like the registry beside it.
 */

/** `import`: copied from the owner's old calendar (lib/import). Nobody asked us to be here, so nobody is written to on its account. */
export type BookingSource = "web" | "pass" | "meeting_request" | "import";

/**
 * An entry of an old calendar that is not exactly one booking here. Two entries can share a time there,
 * and deltat takes one, so the other has a booking for the rest of its time, or none. Its row is then
 * the only place that knows it, and what `lacks` says can be held by nobody (closing.ts): when the
 * booking that has that time goes, the entry gets it (import/still-taken.ts).
 */
const OldEntrySchema = z.object({
  /** On every booking it has, so that they are cancelled together. */
  label: z.string(),
  /** Its whole time. */
  start: z.number(),
  end: z.number(),
  wholeDay: z.boolean(),
  /** How many it takes where several fit. Whole days take all. */
  places: z.number(),
  /** The parts of its time that something else has, with the turnover. */
  lacks: z.array(z.object({ start: z.number(), end: z.number() })),
});
export type OldEntry = Readonly<z.infer<typeof OldEntrySchema>>;

export interface BookingDetails {
  /** With `oldEntry` an id that deltat has no booking for. */
  readonly bookingId: string;
  readonly calendarId: string;
  /**
   * The account the booking belongs to (`iss#sub`), or null for a visitor without one. It decides whose
   * booking it is; the name is only what someone typed. Never shown, not even to the calendar's owner.
   */
  readonly account: string | null;
  readonly name: string;
  readonly email: string | null;
  readonly note: string | null;
  /** What they answered to the owner's questions. Absent on bookings from before there were any, and none is none. */
  readonly answers?: readonly Answer[];
  /** Until when they can cancel it, as it was shown when they booked. Absent is until it starts. */
  readonly cancel?: CancelRule;
  readonly source: BookingSource;
  readonly createdAt: number;
  /**
   * The owner entered it or brought it over, and no message went to this address, so none goes there
   * when it is cancelled: nothing shows that whoever has the address knows of it.
   */
  readonly guestUntold?: boolean;
  readonly oldEntry?: OldEntry;
}

/** At rest: rows written before bookings had an account lack the field, and read as null. The rest is read on load. */
type StoredDetails = Omit<BookingDetails, "account" | "answers" | "cancel"> & { readonly account?: string | null; readonly answers?: unknown; readonly cancel?: unknown };

/** Whatever the two hold, the booking they belong to is kept. */
const readDetails = (d: StoredDetails): BookingDetails => ({
  ...d,
  account: d.account ?? null,
  answers: d.answers === undefined ? undefined : StoredAnswers.parse(d.answers),
  cancel: StoredCancelRule.safeParse(d.cancel).data,
});

export interface BookingDetailsStore {
  /** All of these or none, so nobody has half of what was booked or copied in one go. Throws DetailsFull where there is no room. */
  put(...details: BookingDetails[]): Promise<void>;
  get(bookingId: string): Promise<BookingDetails | undefined>;
  forCalendar(calendarId: string): Promise<BookingDetails[]>;
  forCalendars(calendarIds: readonly string[]): Promise<BookingDetails[]>;
  /** Every entry of an old calendar that is not exactly one booking, on whichever calendar. */
  oldEntries(): Promise<BookingDetails[]>;
  /** Every row an account made, on any calendar. A visitor's rows have no account and are in nobody's list. */
  forAccount(account: string): Promise<BookingDetails[]>;
  /**
   * Delete the rows of one booking or of several, or every row with this email (case-insensitive), in
   * one write. Of an old entry (`oldEntry`) with that email only the person goes: its time is still
   * taken, and nothing else says so. Returns how many.
   */
  erase(match: { bookingId: string | readonly string[] } | { email: string }): Promise<number>;
  /**
   * Remove rows whose booking the kernel no longer has. `liveIds` answers one calendar's current
   * booking ids, or null when it cannot tell (that calendar's rows are kept). Rows younger than the
   * grace period are kept too: their booking may be newer than the read. An old entry has no booking to
   * go by and is kept until it is over. Returns how many went.
   */
  sweep(liveIds: (calendarId: string) => Promise<ReadonlySet<string> | null>): Promise<number>;
}

/** Long enough that a row is never older than the kernel read the sweep compares it with. */
const SWEEP_GRACE_MS = 60 * 60 * 1000;
const MAX_ROWS = 100_000;
/** Whole calendars arrive by the thousand. They may fill half the store, so that a few of them never stop everyone else from booking. */
const MAX_ROWS_WITH_IMPORT = MAX_ROWS / 2;

/** There was no room for all of them, and none was stored. */
export class DetailsFull extends Error {}

const REF_PREFIX = "ref_";

/** A kernel label that says nothing about anyone, unique per booking so a lost reply can still find it. */
export const opaqueRef = (): string => `${REF_PREFIX}${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;

export const isOpaqueRef = (label: string): boolean => label.startsWith(REF_PREFIX) && !label.includes(" ");

/**
 * What was booked in one go with this booking, itself included. The label ties them together, and it is
 * the only thing that does: no list of a group can disagree with the bookings there are.
 */
export const bookedTogether = <B extends { readonly id: string; readonly label: string | null }>(all: readonly B[], one: B): B[] =>
  one.label !== null && isOpaqueRef(one.label) ? all.filter((b) => b.label === one.label) : [one];

/** What the guest's own calendar knows the booking by, wherever the file came from: one entry for a group. */
export const calendarUid = (booking: { readonly id: string; readonly label: string | null }): string =>
  `${booking.label !== null && isOpaqueRef(booking.label) ? booking.label : booking.id}@deltat`;

export interface Who {
  readonly name: string;
  readonly email: string | null;
  readonly note: string | null;
  /** Their words, for the calendar's owner and themselves only. */
  readonly answers: readonly Answer[];
  /** Read from an old kernel label, written before names left the kernel. */
  readonly legacy: boolean;
  /** No message goes to this address about a cancel (BookingDetails). */
  readonly guestUntold: boolean;
}

/** Who booked, for the owner: the details row, else a legacy name in the label, else nobody known. */
export function whoBooked(booking: { label: string | null }, details: BookingDetails | undefined): Who | null {
  if (details) return { name: details.name, email: details.email, note: details.note, answers: details.answers ?? [], legacy: false, guestUntold: details.guestUntold ?? false };
  const label = booking.label?.trim();
  return label && !isOpaqueRef(label) ? { name: label, email: null, note: null, answers: [], legacy: true, guestUntold: false } : null;
}

/** A kernel booking as an authorized reader sees it: its time, and who booked it. The label stays behind. */
export interface BookingWithWho {
  readonly id: string;
  readonly resourceId: string;
  readonly start: number;
  readonly end: number;
  readonly who: Who | null;
  /** The other calendars, tables or seats booked in one go with it, by id. They are cancelled together. */
  readonly alongWith: readonly string[];
}

/**
 * Join the kernel's bookings with their details. Joined from the kernel's side, so a details row
 * whose booking is gone is never shown, whatever the sweep has or has not removed yet.
 */
export async function withWho(
  store: BookingDetailsStore,
  bookings: readonly { id: string; resourceId: string; start: number; end: number; label: string | null }[]
): Promise<BookingWithWho[]> {
  const groups = Map.groupBy(bookings.filter((b) => b.label !== null && isOpaqueRef(b.label)), (b) => b.label);
  return Promise.all(
    bookings.map(async (b) => ({
      id: b.id,
      resourceId: b.resourceId,
      start: b.start,
      end: b.end,
      who: whoBooked(b, await store.get(b.id).catch(() => undefined)),
      // Several on the same one are the pieces of an old entry.
      alongWith: (groups.get(b.label) ?? []).filter((o) => o.resourceId !== b.resourceId).map((o) => o.resourceId),
    }))
  );
}

/** An entry of an old calendar that is not exactly one booking here, as its owner sees it: once, with its whole time. */
export interface OldEntryWithWho {
  readonly id: string;
  readonly resourceId: string;
  readonly start: number;
  readonly end: number;
  readonly who: Who;
  /** The bookings it has, by id. Cancelling it or one of them cancels them all. */
  readonly pieces: readonly string[];
  /** Something else has some of its time, or all of it. */
  readonly shares: boolean;
}

export async function oldEntriesWithWho(
  store: BookingDetailsStore,
  calendarIds: readonly string[],
  bookings: readonly { readonly id: string; readonly resourceId: string; readonly label: string | null }[]
): Promise<OldEntryWithWho[]> {
  return (await store.forCalendars(calendarIds)).flatMap(({ bookingId, calendarId, name, email, note, guestUntold = false, oldEntry }) => {
    if (!oldEntry) return [];
    const { start, end, label, lacks } = oldEntry;
    const pieces = bookings.filter((b) => b.resourceId === calendarId && b.label === label).map((b) => b.id);
    return [{ id: bookingId, resourceId: calendarId, start, end, who: { name, email, note, answers: [], legacy: false, guestUntold }, pieces, shares: lacks.length > 0 }];
  });
}

const SOURCES: readonly BookingSource[] = ["web", "pass", "meeting_request", "import"];
const isNullableString = (v: unknown) => v === null || typeof v === "string";

function isDetails(v: unknown): v is StoredDetails {
  if (typeof v !== "object" || v === null) return false;
  const r: Record<string, unknown> = Object.fromEntries(Object.entries(v));
  return (
    typeof r.bookingId === "string" &&
    typeof r.calendarId === "string" &&
    (r.account === undefined || isNullableString(r.account)) &&
    typeof r.name === "string" &&
    isNullableString(r.email) &&
    isNullableString(r.note) &&
    SOURCES.some((s) => s === r.source) &&
    typeof r.createdAt === "number" &&
    (r.oldEntry === undefined || OldEntrySchema.safeParse(r.oldEntry).success)
  );
}

/**
 * A row this version cannot read, by a newer one that ran on this file before a rollback. Shown to
 * nobody here and written back as it is, because the newer version comes back for it.
 */
interface Unread {
  readonly unread: unknown;
}
type Kept = BookingDetails | Unread;
const isRead = (row: Kept): row is BookingDetails => !("unread" in row);

/** The two things a row is erased by. */
const saidIn = (row: unknown): { readonly bookingId?: unknown; readonly email?: unknown } => (typeof row === "object" && row !== null ? row : {});

/** Null where there is nothing that can be read. */
function load(path: string): Map<string, Kept> | null {
  try {
    if (!existsSync(path)) return null;
    const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
    const stored: unknown = typeof parsed === "object" && parsed !== null ? Object.fromEntries(Object.entries(parsed)).rows : undefined;
    if (!Array.isArray(stored)) return null;
    const rows = stored.filter(isDetails).map((d) => [d.bookingId, readDetails(d)] as const);
    // Under the same key in every process and after every reading, so that one erased here is not taken
    // over again from what another process wrote. Two with one booking id both stay.
    const unread = Map.groupBy(stored.filter((d) => !isDetails(d)), (d) => String(saidIn(d).bookingId ?? JSON.stringify(d)));
    return new Map<string, Kept>([...rows, ...[...unread].flatMap(([id, same]) => same.map((d, n) => [`unread ${n} ${id}`, { unread: d }] as const))]);
  } catch {
    return null;
  }
}

const sameEmail = (a: string | null, b: string) => a !== null && a.trim().toLowerCase() === b.trim().toLowerCase();

export function openBookingDetailsStore(path: string, opts?: { now?: () => number }): BookingDetailsStore {
  const now = opts?.now ?? Date.now;
  const shared = sharedRows<Kept>(path, {
    read: () => load(path),
    content(rows) {
      const all = [...rows.values()];
      return { version: 1, rows: [...all.filter(isRead), ...all.flatMap((row) => (isRead(row) ? [] : [row.unread]))] };
    },
  });
  const readable = (): BookingDetails[] => [...shared.now().values()].filter(isRead);

  return {
    async put(...details) {
      if (details.length === 0) return;
      const rows = shared.now();
      const added = details.filter((d) => !rows.has(d.bookingId));
      const most = added.some((d) => d.source === "import") ? MAX_ROWS_WITH_IMPORT : MAX_ROWS;
      // Those that cannot be read don't count: after a rollback nobody could book otherwise.
      if (added.length > 0 && [...rows.values()].filter(isRead).length + added.length > most) throw new DetailsFull(`no room for ${added.length} more booking details`);
      shared.write(rows, new Map<string, Kept>([...rows, ...details.map((d) => [d.bookingId, d] as const)]));
    },
    async get(bookingId) {
      const row = shared.now().get(bookingId);
      return row && isRead(row) ? row : undefined;
    },
    async forCalendar(calendarId) {
      return readable().filter((d) => d.calendarId === calendarId);
    },
    async forCalendars(calendarIds) {
      const wanted = new Set(calendarIds);
      return readable().filter((d) => wanted.has(d.calendarId));
    },
    async oldEntries() {
      return readable().filter((d) => d.oldEntry !== undefined);
    },
    async forAccount(account) {
      return readable().filter((d) => d.account === account);
    },
    async erase(match) {
      const ids = "bookingId" in match ? new Set<unknown>([match.bookingId].flat()) : null;
      const isMeant = (row: Kept): boolean => {
        const { bookingId, email } = saidIn(isRead(row) ? row : row.unread);
        return "email" in match ? typeof email === "string" && sameEmail(email, match.email) : ids?.has(bookingId) === true;
      };
      // Somebody who wants to be forgotten is forgotten in the rows that cannot be read too.
      const rows = shared.now();
      const meant = [...rows].filter(([, row]) => isMeant(row));
      if (meant.length === 0) return 0;
      const next = new Map(rows);
      for (const [key, row] of meant) {
        if ("email" in match && isRead(row) && row.oldEntry) next.set(key, { ...row, name: "Text deleted", email: null, note: null });
        else next.delete(key);
      }
      shared.write(rows, next);
      return meant.length;
    },
    async sweep(liveIds) {
      const cutoff = now() - SWEEP_GRACE_MS;
      const calendars = [...new Set(readable().map((d) => d.calendarId))];
      const live = new Map(await Promise.all(calendars.map(async (c) => [c, await liveIds(c).catch(() => null)] as const)));
      const orphans = readable()
        .filter((d) => d.createdAt < cutoff)
        .filter((d) => {
          if (d.oldEntry) return d.oldEntry.end < cutoff;
          const ids = live.get(d.calendarId);
          return ids !== null && ids !== undefined && !ids.has(d.bookingId);
        })
        .map((d) => d.bookingId);
      if (orphans.length === 0) return 0;
      const gone = new Set(orphans);
      const rows = shared.now();
      shared.write(rows, new Map([...rows].filter(([key]) => !gone.has(key))));
      return gone.size;
    },
  };
}
