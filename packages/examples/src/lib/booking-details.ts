import { z } from "zod";
import { StoredAnswers, type Answer } from "./booking-questions";
import { StoredCancelRule, type CancelRule } from "./booking-rules";
import { listFile, type StoreFile } from "./move-files";
import { LIMITS } from "./site-limits";
import { storedRows } from "./stored-rows";

/**
 * Who booked: account, name, email, note and what they answered to the owner's questions, kept by the app against the kernel's booking id.
 *
 * deltat is a timeline database and holds time only (NOT-02, GAP-02). A booking's kernel label is an
 * opaque reference (`opaqueRef`), never a person's name, so the WAL holds nothing to erase. These
 * rows are the one place the person is written.
 *
 * - Write order: this row first, then the kernel booking under the same id, so no booking is ever
 *   without its person (book-held.ts). A row whose booking the kernel does not have (cancelled,
 *   collected, or never landed) is hidden on read, because readers join from the kernel's bookings,
 *   and is removed by `sweep` (start-up and daily, demo/server.ts). A payment has the person in its
 *   own row, and writes this one before it says that the time is booked (purchase-service.ts).
 * - Erase (a data-subject request, or an owner's cancel): `erase({ bookingId })` or
 *   `erase({ email })` deletes the rows outright. The kernel booking, being time only, needs nothing.
 *   Meeting requests keep the requester's contact and answers in their own store (`MeetingRequestStore.erase`),
 *   a message that waits to be sent has the address too (`GuestMail.erase`, guest-mail.ts), and an old
 *   calendar that is not switched over yet has the entries that were not copied (`Imports.erase`,
 *   import/imports.ts, which also finds a name); erase it there as well.
 * - Bookings made before this store existed have the name in their label. `whoBooked` reads it as a
 *   fallback marked `legacy`; the WAL is not rewritten.
 *
 * Async throughout, so that a database on another computer can take over without any caller changing.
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
  /** The hold it was made from, so that whoever asks a second time learns that it was booked the first time. */
  readonly holdId?: string;
  readonly oldEntry?: OldEntry;
}

/** At rest: rows written before bookings had an account lack the field, and read as null. The rest is read on load. */
type StoredDetails = Omit<BookingDetails, "account" | "answers" | "cancel"> & { readonly account?: string | null; readonly answers?: unknown; readonly cancel?: unknown };

/** Whatever the two hold, the booking they belong to is kept. */
const readDetails = (d: StoredDetails, canonicalAccount: (account: string) => string): BookingDetails => ({
  ...d,
  account: d.account ? canonicalAccount(d.account) : null,
  answers: d.answers === undefined ? undefined : StoredAnswers.parse(d.answers),
  cancel: StoredCancelRule.safeParse(d.cancel).data,
});

export interface BookingDetailsStore {
  /** All of these or none, so nobody has half of what was booked or copied in one go. Throws DetailsFull where there is no room. */
  put(...details: BookingDetails[]): Promise<void>;
  /** The same for a booking whose money is reserved already. It is never refused for want of room: that was asked before anybody paid. */
  putPaid(...details: BookingDetails[]): Promise<void>;
  /** Whose share leaves no room for one more booking on this calendar, or null where there is room. */
  fullFor(calendarId: string): Full | null;
  get(bookingId: string): Promise<BookingDetails | undefined>;
  forCalendar(calendarId: string): Promise<BookingDetails[]>;
  forCalendars(calendarIds: readonly string[]): Promise<BookingDetails[]>;
  /** Every entry of an old calendar that is not exactly one booking, on whichever calendar. */
  oldEntries(): Promise<BookingDetails[]>;
  /** Every row an account made, on any calendar. A visitor's rows have no account and are in nobody's list. */
  forAccount(account: string): Promise<BookingDetails[]>;
  /** The same at this very moment, for whoever counts them and writes in one step (`alone`). */
  accountRows(account: string): BookingDetails[];
  /** How many rows these calendars and tables have, at this very moment. */
  countOn(calendarIds: readonly string[]): number;
  /** The accounts that booked with this email, for whoever runs the site (demo/scripts/blocks.ts). */
  accountsWith(email: string): string[];
  /** Do `work` while no other process writes, so that what it counted still holds when it writes. */
  alone<T>(work: () => T): T;
  /**
   * What the owner of these calendars entered for guests is the next owner's from now on, without
   * those that `isTheirs` says are the old one's own. Not a promise, because it is one step with the
   * change of owner (BookableRegistry.handOver).
   */
  passOn(input: { readonly calendarIds: readonly string[]; readonly from: string; readonly to: string; readonly isTheirs: (bookingId: string) => boolean }): void;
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
/** Whole calendars arrive by the thousand. They may fill half the store, so that a few of them never stop everyone else from booking. */
const MAX_ROWS_WITH_IMPORT = LIMITS.records / 2;

/** What is full: the calendar's share, its owner's share of all their calendars, or the whole site. */
export type Full = "calendar" | "owner" | "site";

/** How much of the store the calendars `ids` can have together (fair-share.ts). */
export interface Share {
  readonly of: Exclude<Full, "site">;
  readonly ids: readonly string[];
  readonly most: number;
}

/** There was no room for all of them, and none was stored. */
export class DetailsFull extends Error {
  constructor(
    readonly full: Full,
    message: string
  ) {
    super(message);
  }
}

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

const listed = listFile("rows", "bookingId", { by: ["calendarId", "account"] });
/**
 * A row this version cannot read was written by a newer one, before a rollback. It is shown to nobody
 * and stays as it is, because the newer version comes back for it. Where a file has the same booking
 * twice, the last one counts, and that is the one that can be read.
 */
export const bookingDetailsFile: StoreFile = {
  ...listed,
  rowsOf(file) {
    const { read = [], unread = [] } = Object.groupBy(listed.rowsOf(file), ([, row]) => (isDetails(row) ? "read" : "unread"));
    return [...unread, ...read];
  },
};

const sameEmail = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const emailIn = (row: unknown): unknown => (typeof row === "object" && row !== null && "email" in row ? row.email : undefined);

export function openBookingDetailsStore(
  path: string,
  opts?: {
    now?: () => number;
    /** Maps a stored account to the one id its person has now (auth-config.ts canonicalPrincipalId). */
    canonicalAccount?: (account: string) => string;
    /** The shares a calendar or table counts towards. Left out: there is only the site's own limit. */
    sharesOf?: (calendarId: string) => readonly Share[];
  }
): BookingDetailsStore {
  const now = opts?.now ?? Date.now;
  const canonicalAccount = opts?.canonicalAccount ?? ((account) => account);
  const sharesOf = opts?.sharesOf ?? (() => []);
  const rows = storedRows<BookingDetails>(path, bookingDetailsFile, (row) => (isDetails(row) ? readDetails(row, canonicalAccount) : null));

  const once: { unread?: number } = {};
  /** All rows are read to know it, so only where it matters, and once: a full store is asked again with every hold. */
  const unread = () => (once.unread ??= rows.count() - rows.all().length);

  /** Whose share would be passed with as many more on these calendars, one entry for each new row. */
  const fullWith = (calendarIds: readonly string[], most: number): Full | null => {
    if (calendarIds.length === 0) return null;
    const isFull = (stored: number) => stored + calendarIds.length > most;
    // Those that cannot be read don't count: after a rollback nobody could book otherwise.
    if (isFull(rows.count()) && isFull(rows.count() - unread())) return "site";
    // Every table of a place has the same shares, so each is counted once.
    const shares = new Map([...new Set(calendarIds)].flatMap(sharesOf).map((share) => [`${share.of} ${share.ids.join()}`, share]));
    const passed = [...shares.values()].find(({ ids, most: theirs }) => {
      const here = new Set(ids);
      return rows.countWhere("calendarId", ids) + calendarIds.filter((id) => here.has(id)).length > theirs;
    });
    return passed?.of ?? null;
  };
  /** The rows are looked up by the id they were written with, which can be one the person had before. */
  const accountRows = (account: string) => rows.where("account", rows.valuesOf("account").filter((stored) => canonicalAccount(stored) === account));
  const write = (details: readonly BookingDetails[]) => rows.change(details.map((d) => [d.bookingId, d]));

  return {
    async put(...details) {
      if (details.length === 0) return;
      rows.alone(() => {
        const added = details.filter((d) => !rows.get(d.bookingId));
        const full = fullWith(added.map((d) => d.calendarId), added.some((d) => d.source === "import") ? MAX_ROWS_WITH_IMPORT : LIMITS.records);
        if (full) throw new DetailsFull(full, `no room for ${added.length} more booking details, because of the limit for one ${full}`);
        write(details);
      });
    },
    async putPaid(...details) {
      write(details);
    },
    fullFor: (calendarId) => fullWith([calendarId], LIMITS.records),
    alone: rows.alone,
    async get(bookingId) {
      return rows.get(bookingId);
    },
    async forCalendar(calendarId) {
      return rows.where("calendarId", [calendarId]);
    },
    async forCalendars(calendarIds) {
      return rows.where("calendarId", calendarIds);
    },
    async oldEntries() {
      return rows.all().filter((d) => d.oldEntry !== undefined);
    },
    async forAccount(account) {
      return accountRows(account);
    },
    accountRows,
    countOn: (calendarIds) => rows.countWhere("calendarId", calendarIds),
    accountsWith: (email) => rows.all().flatMap((d) => (d.email !== null && sameEmail(d.email, email) ? (d.account ?? []) : [])),
    passOn({ calendarIds, from, to, isTheirs }) {
      const entered = rows.where("calendarId", calendarIds).filter((d) => d.account === from && !isTheirs(d.bookingId));
      rows.change(entered.map((d) => [d.bookingId, { ...d, account: to }]));
    },
    async erase(match) {
      if ("bookingId" in match) return rows.change([], [match.bookingId].flat());
      // Somebody who wants to be forgotten is forgotten in the rows that cannot be read too.
      const theirs = rows.asWritten().filter(([, row]) => {
        const email = emailIn(row);
        return typeof email === "string" && sameEmail(email, match.email);
      });
      const kept = theirs.flatMap(([id, row]) => (isDetails(row) && row.oldEntry ? [[id, { ...readDetails(row, canonicalAccount), name: "Text deleted", email: null, note: null, answers: undefined }] as const] : []));
      const keptIds = new Set(kept.map(([id]) => id));
      rows.change(kept, theirs.map(([id]) => id).filter((id) => !keptIds.has(id)));
      return theirs.length;
    },
    async sweep(liveIds) {
      const cutoff = now() - SWEEP_GRACE_MS;
      const calendars = [...new Set(rows.all().map((d) => d.calendarId))];
      const live = new Map(await Promise.all(calendars.map(async (c) => [c, await liveIds(c).catch(() => null)] as const)));
      const orphans = rows.all()
        .filter((d) => d.createdAt < cutoff)
        .filter((d) => {
          if (d.oldEntry) return d.oldEntry.end < cutoff;
          const ids = live.get(d.calendarId);
          return ids !== null && ids !== undefined && !ids.has(d.bookingId);
        })
        .map((d) => d.bookingId);
      return rows.change([], orphans);
    },
  };
}
