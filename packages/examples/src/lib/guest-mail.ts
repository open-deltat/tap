import { createHash } from "node:crypto";
import type { DeltaT } from "@open-deltat/client";
import { expandRecurrence } from "@open-deltat/client/recurrence";
import { z } from "zod";
import { dateRangeInZone } from "../examples/builder/schedule";
import { calendarUid, opaqueRef } from "./booking-details";
import { renderBooking } from "./ics";
import type { Mail, MailServer } from "./mail-server";
import { dayAndTime, describeSpan } from "./meeting-request-service";
import type { StoreFile } from "./move-files";
import { nameTogether, type BookableRegistry } from "./public-bookables";
import { sharedRows } from "./shared-rows";

/**
 * Messages about a booking. The guest hears that it is booked, and that the owner cancelled it. The
 * owner hears that a guest booked, and that a guest cancelled: each time, once a day or never.
 *
 * A message is written to the disk before the booking or the cancel is tried, and before it is sent
 * deltat is asked whether that really happened. So a crash at any point loses nothing and claims
 * nothing: after a restart the message is still here, and deltat knows the truth.
 *
 * What that guarantees, once the message is on the disk:
 * - It is sent at most twice. A copy is counted on the disk before it goes out. Only when the site or
 *   the connection dies while sending, nobody knows whether it arrived, and it is sent once more.
 * - It is lost only if that happens twice, or if the mail server takes no mail for two days.
 * - It is never sent for a booking that does not exist any more, or a cancel that did not happen.
 *
 * A row holds an address or a name, so it goes as soon as it is sent. What stays for a day is an id
 * without a person, so that a step that is run again does not send again, and the counts for the daily
 * limits, so that a restart does not start them over.
 *
 * Anyone can type somebody else's address, and anyone can name a calendar. So that nobody writes to
 * strangers in our name, only the address that the person's own sign-in confirmed is told what was
 * booked. Any other gets our words alone, and only so many a day.
 */

const Reader = z.discriminatedUnion("who", [
  z.object({
    who: z.literal("guest"),
    email: z.string(),
    /** The address that the sign-in of whoever booked confirmed. */
    confirmed: z.boolean(),
    /** Booked with the guest's own account, so they can cancel it in "Your bookings". */
    hasAccount: z.boolean(),
    /** Cancelled, and what was paid by card goes back. */
    refunded: z.boolean(),
  }),
  z.object({
    who: z.literal("owner"),
    /** Their account. The address is looked up when it is sent. */
    owner: z.string(),
    guestName: z.string(),
    /** Not in the message. It is here so that erasing the guest finds this row. */
    guestEmail: z.string().nullable(),
    /** The daily message it goes out in, or null for one of its own. */
    digest: z.string().nullable(),
  }),
]);
type Reader = z.infer<typeof Reader>;

const Row = z.object({
  id: z.string(),
  kind: z.enum(["booked", "cancelled"]),
  /** The opaque reference of the booking in deltat, which a group shares. */
  label: z.string(),
  calendarIds: z.array(z.string()).min(1),
  start: z.number(),
  end: z.number(),
  timezone: z.string(),
  /** What was booked, in the owner's words. */
  title: z.string(),
  /** The calendar whose booking page it was: the place, when tables or seats were booked. */
  pageId: z.string(),
  reader: Reader,
  createdAt: z.number(),
  notBefore: z.number(),
  giveUpAt: z.number(),
  /** How often the server has refused it. */
  refusals: z.number(),
  /** How many copies may have gone out. */
  copies: z.number(),
});
type Row = z.infer<typeof Row>;

export const OWNER_MAIL = ["each", "daily", "never"] as const;
export type OwnerMail = (typeof OWNER_MAIL)[number];
/** `email` is the one the account's sign-in confirmed, or null while none did. `when` matters to owners only. */
const Account = z.object({ email: z.string().nullable(), when: z.enum(OWNER_MAIL) });
type Account = z.infer<typeof Account>;
/** A first calendar gets few bookings, and missing one costs more than a message too many. */
const NEW_ACCOUNT: Account = { email: null, when: "each" };

/** Where the owner hears about bookings, and how often. */
export interface OwnerSetting {
  readonly email: string | null;
  /** False when it is only what they typed to make an account on a site that checks no addresses. */
  readonly confirmed: boolean;
  readonly when: OwnerMail;
  /** When typed addresses get confirmations again, while today's for this owner's calendars are used up. */
  readonly guestsWaitUntil: number | null;
}

/** Who a confirmation can still go to: any address, or only the one the person's sign-in confirmed (null: none). */
export type MailReach = { readonly kind: "any" } | { readonly kind: "only"; readonly email: string | null };

type Happening = Pick<Row, "kind" | "label" | "calendarIds" | "start" | "end" | "timezone" | "title" | "pageId">;

export interface GuestNote extends Happening {
  /** Who answers for the calendar, or null for one without an owner. */
  readonly calendarOwner: string | null;
  /** On an example calendar: nobody hears anything, whatever address was typed. */
  readonly example?: boolean;
  /** Null when they left no address, or when it was they who cancelled. `account` is the one that booked. */
  readonly guest: { readonly email: string; readonly account: string | null; readonly refunded: boolean } | null;
  /** Null when there is no owner, or when it was the owner's own doing. */
  readonly owner: { readonly owner: string; readonly guestName: string; readonly guestEmail: string | null } | null;
}

/** What a message has to know about the calendar, or the tables of one place, that it is about. */
export function aboutCalendars(
  registry: Pick<BookableRegistry, "get" | "ownerOf">,
  calendarIds: readonly string[]
): Pick<GuestNote, "calendarIds" | "timezone" | "title" | "pageId" | "calendarOwner" | "example"> {
  const [first = ""] = calendarIds;
  const record = registry.get(first);
  return {
    calendarIds: [...calendarIds],
    timezone: record?.timezone ?? "UTC",
    title: nameTogether(registry, calendarIds),
    pageId: record?.partOf ?? first,
    calendarOwner: registry.ownerOf(first) ?? null,
    example: record?.example ?? false,
  };
}

/** The owner as a reader of what `by` did, or null when that is the owner. */
export const tellOwner = (owner: string | undefined, by: { account: string | null; name: string; email: string | null }): GuestNote["owner"] =>
  owner === undefined || owner === by.account ? null : { owner, guestName: by.name, guestEmail: by.email };

/** What booking and cancelling need: say it before the step, and `done` after it, however it went. */
export interface GuestNotes {
  /** Whether messages go out at all here, so that a screen can say so. */
  readonly on: boolean;
  /** Asked before this account (null for none) books, so that a screen can say when no email will come. */
  reach(about: Pick<GuestNote, "calendarOwner" | "pageId" | "example">, account: string | null): MailReach;
  /** `willSend`: the guest gets one. */
  begin(note: GuestNote): { readonly willSend: boolean; done(): void };
  /** No guest is written to about these bookings, now or when the owner cancels one. */
  readonly ownersOnly?: true;
}

export interface OwnerSettings {
  get(owner: string): OwnerSetting;
  choose(owner: string, when: OwnerMail): void;
}

export interface GuestMail extends GuestNotes {
  readonly owners: OwnerSettings;
  /** The address the identity provider has confirmed for this account. Never one that was typed. */
  signedIn(account: string, email: string): void;
  /** Send what is due. Runs one at a time; another call meanwhile makes it look once more. */
  run(): Promise<void>;
  /** Delete what waits for or names this address (a data-subject request). Returns how many. */
  erase(email: string): number;
}

/**
 * Keep the address a sign-in came with, if the identity provider says it is theirs. Best effort:
 * nobody is kept from signing in by it.
 */
export function keepAddress(
  mail: Pick<GuestMail, "signedIn">,
  account: string,
  contact: { readonly email: string | null; readonly emailVerified: boolean } | null
): void {
  if (!contact?.email || !contact.emailVerified) return;
  try {
    mail.signedIn(account, contact.email);
  } catch (err) {
    console.error(`An address could not be written down: ${String(err)}`);
  }
}

/** For a site without a mail server. */
export const noGuestNotes = {
  on: false,
  reach: () => ({ kind: "only", email: null }),
  begin: () => ({ willSend: false, done: () => {} }),
} satisfies GuestNotes;
/** The owner still hears of it. A guest who came through delt.at would get a link to an address they cannot open. */
export const ownersOnly = (mail: GuestNotes): GuestNotes => ({
  ...noGuestNotes,
  ownersOnly: true,
  begin: (note) => mail.begin({ ...note, guest: null }),
});
export const noGuestMail: GuestMail = {
  ...noGuestNotes,
  owners: { get: () => ({ ...NEW_ACCOUNT, confirmed: false, guestsWaitUntil: null }), choose: () => {} },
  signedIn: () => {},
  run: async () => {},
  erase: () => 0,
};

const DAY_MS = 86_400_000;
/** What has not happened this long after it was tried never will: every hold behind it has run out. */
const NEVER_HAPPENED_MS = 15 * 60_000;
const GIVE_UP_MS = 2 * DAY_MS;
/** After a mail server that could not be used, or that stopped answering. */
const SERVER_REST_MS = 60_000;
const MAX_COPIES = 2;
const MAX_ROWS = 10_000;
const A_DAY_PER_ADDRESS = 10;
/**
 * To addresses that were typed, all of them together: by one account that books, and for the
 * calendars of one owner. More for cancels, because an owner who deletes a calendar cancels weeks of
 * bookings at once, and all these guests have to know.
 */
export const TYPED_A_DAY = { account: 20, owner: { booked: 50, cancelled: 1_000 } } as const;
/** Anyone can book. Past this the rest comes in the daily message. */
const SINGLE_A_DAY_PER_OWNER = 100;
const WAITING_PER_OWNER = 500;
const waitAfter = (refusals: number) => Math.min(6 * 60, 4 ** refusals) * 60_000;

const Stored = z.object({
  rows: z.array(Row),
  sent: z.array(z.object({ id: z.string(), at: z.number() })),
  accounts: z.record(z.string(), Account),
  /** How many messages count against a daily limit, by its key, and since when. Not in files from before it was kept. */
  used: z.record(z.string(), z.object({ since: z.number(), count: z.number() })).default({}),
});
type Stored = z.infer<typeof Stored>;

/**
 * What is stored, with the ids its people have now. Two rows of one person become one, and what they
 * chose or confirmed wins over what every new account starts with. The daily counts in `used` keep the
 * old ids, so they start over once. What stays the same stays the same object, because `write` writes
 * down only what does not.
 */
function withAccounts(stored: Stored, canonicalAccount: (account: string) => string): Stored {
  const one = (rows: readonly Account[]): Account => {
    const [only, ...others] = rows;
    if (only && others.length === 0) return only;
    return {
      email: rows.findLast((a) => a.email !== NEW_ACCOUNT.email)?.email ?? NEW_ACCOUNT.email,
      when: rows.findLast((a) => a.when !== NEW_ACCOUNT.when)?.when ?? NEW_ACCOUNT.when,
    };
  };
  const people = Map.groupBy(Object.entries(stored.accounts), ([account]) => canonicalAccount(account));
  const ofOwner = (row: Row): Row => {
    if (row.reader.who !== "owner") return row;
    const owner = canonicalAccount(row.reader.owner);
    return owner === row.reader.owner ? row : { ...row, reader: { ...row.reader, owner } };
  };
  return {
    ...stored,
    rows: stored.rows.map(ofOwner),
    accounts: Object.fromEntries([...people].map(([account, rows]) => [account, one(rows.map(([, a]) => a))])),
  };
}

/** The same in pieces, one row in the database each. */
const Piece = z.discriminatedUnion("part", [
  z.object({ part: z.literal("rows"), key: z.string(), value: Row }),
  z.object({ part: z.literal("sent"), key: z.string(), value: Stored.shape.sent.element }),
  z.object({ part: z.literal("accounts"), key: z.string(), value: Account }),
  z.object({ part: z.literal("used"), key: z.string(), value: Stored.shape.used.unwrap().valueType }),
]);
type Piece = z.infer<typeof Piece>;

const piecesOf = ({ rows = [], sent = [], accounts = {}, used = {} }: Partial<Stored>): Map<string, Piece> =>
  new Map(
    [
      ...rows.map((value): Piece => ({ part: "rows", key: value.id, value })),
      ...sent.map((value): Piece => ({ part: "sent", key: value.id, value })),
      ...Object.entries(accounts).map(([key, value]): Piece => ({ part: "accounts", key, value })),
      ...Object.entries(used).map(([key, value]): Piece => ({ part: "used", key, value })),
    ].map((piece) => [`${piece.part} ${piece.key}`, piece])
  );
const fromPieces = (pieces: readonly Piece[]): Stored => ({
  rows: pieces.flatMap((p) => (p.part === "rows" ? [p.value] : [])),
  sent: pieces.flatMap((p) => (p.part === "sent" ? [p.value] : [])),
  accounts: Object.fromEntries(pieces.flatMap((p) => (p.part === "accounts" ? [[p.key, p.value]] : []))),
  used: Object.fromEntries(pieces.flatMap((p) => (p.part === "used" ? [[p.key, p.value]] : []))),
});
/** Messages that wait are no reason to stop everybody from booking, so the site starts without them if it must. */
export const guestMailFile: StoreFile = {
  rowsOf: (file) => [...piecesOf(Stored.parse(file))],
  fileOf: (rows) => fromPieces(rows.map(([, row]) => Piece.parse(row))),
  mayBeLost: true,
};

type Text = Pick<Mail, "subject" | "text" | "calendarFile">;
const asText = (paragraphs: readonly (string | false)[]) => `${paragraphs.filter((p) => p !== false).join("\n\n")}\n`;

const TAKE_IT_OUT = "If it is in your calendar, opening the attached file takes it out. Some calendars cannot do that: then delete it there yourself.";
const PUT_IT_IN = "Open the attached file to put it in your calendar.";
const NOT_YOU = "You did not book this? Then somebody typed your address by mistake, and you can ignore this message.";

function guestMessage(row: Happening, reader: Extract<Reader, { who: "guest" }>, opts: { from: string; site: string | null; now: number }): Text {
  const cancelled = row.kind === "cancelled";
  const when = describeSpan(row.start, row.end, row.timezone);
  const { day, time } = dayAndTime(row.start, row.timezone);
  const event = { uid: calendarUid({ id: row.label, label: row.label }), start: row.start, end: row.end, summary: reader.confirmed ? row.title : "Booking" };
  const toPerson = () =>
    cancelled
      ? ["This booking was cancelled by the owner.", `${row.title}\n${when}`, reader.refunded && "What you paid goes back to your card.", TAKE_IT_OUT]
      : [
          "Your booking is confirmed.",
          `${row.title}\n${when}`,
          PUT_IT_IN,
          reader.hasAccount && opts.site ? `To cancel it, go to ${opts.site}/dashboard/bookings` : "To change or cancel it, contact the owner directly.",
          NOT_YOU,
        ];
  // Not a word of the owner's or the guest's: whoever typed this address may know neither.
  const toTyped = () => [
    cancelled ? "A booking made with this address was cancelled." : "A booking was made with this address.",
    when,
    opts.site !== null && `See where: ${opts.site}/b/${row.pageId}`,
    cancelled ? TAKE_IT_OUT : PUT_IT_IN,
    NOT_YOU,
  ];
  const paragraphs = reader.confirmed ? toPerson() : toTyped();
  return {
    subject: `${cancelled ? "Cancelled" : "Booked"}: ${day}, ${time}`,
    text: asText(paragraphs),
    calendarFile: { method: cancelled ? "CANCEL" : "PUBLISH", content: renderBooking(event, { cancelled, organizer: opts.from, now: opts.now }) },
  };
}

/**
 * The name a guest typed, for the owner's mail: letters only, or null when it has none. Without dots,
 * slashes, digits, @ and line breaks a mail program can make no link of it, and it cannot leave its
 * quotes or its line.
 */
function typedName({ reader }: Row): string | null {
  if (reader.who !== "owner") return null;
  const letters = [...reader.guestName].map((c) => (/[\p{L}\p{M}'’-]/u.test(c) ? c : " ")).join("");
  const name = letters.split(" ").filter(Boolean).join(" ");
  return /\p{L}/u.test(name) ? [...name].slice(0, 40).join("").trim() : null;
}

const NEWS = { booked: "New booking", cancelled: "Cancelled by the guest" } as const;

function ownerMessage(rows: readonly [Row, ...Row[]], site: string | null): Text {
  const [only] = rows;
  const dashboard = site ? `See your bookings, or change how often you get these messages: ${site}/dashboard` : "Your dashboard has your bookings, and how often you get these messages.";
  if (rows.length === 1) {
    const name = typedName(only);
    const what = [only.title, describeSpan(only.start, only.end, only.timezone), ...(name ? [`Name the guest typed: "${name}"`] : [])];
    return { subject: `${NEWS[only.kind]}: ${only.title}`, text: asText([`${NEWS[only.kind]}.`, what.join("\n"), dashboard]), calendarFile: null };
  }
  const line = (r: Row) => {
    const name = typedName(r);
    return `- ${describeSpan(r.start, r.end, r.timezone)}, ${r.title}${name ? `, "${name}"` : ""}`;
  };
  const inOrder = rows.toSorted((a, b) => a.start - b.start);
  const [booked, cancelled] = [inOrder.filter((r) => r.kind === "booked"), inOrder.filter((r) => r.kind === "cancelled")];
  const counts = [
    booked.length > 0 && `${booked.length} new ${booked.length === 1 ? "booking" : "bookings"}`,
    cancelled.length > 0 && `${cancelled.length} cancelled by guests`,
  ];
  return {
    subject: counts.filter(Boolean).join(", "),
    text: asText([
      booked.length > 0 && ["New bookings:", ...booked.map(line)].join("\n"),
      cancelled.length > 0 && ["Cancelled by guests:", ...cancelled.map(line)].join("\n"),
      "The names in quotes are what the guests typed.",
      rows.length >= WAITING_PER_OWNER && "There were more than fit in this message. Your dashboard has them all.",
      dashboard,
    ]),
    calendarFile: null,
  };
}

/** The next time it is seven in the morning there. */
function nextMorning(now: number, timeZone: string): number {
  const mornings = expandRecurrence({ daysOfWeek: [0, 1, 2, 3, 4, 5, 6], startTime: "07:00", endTime: "08:00", ...dateRangeInZone(now, timeZone, 2), timeZone });
  return mornings.find((m) => m.start > now)?.start ?? now + DAY_MS;
}

const sameAddress = (a: string | null, b: string) => a?.trim().toLowerCase() === b.trim().toLowerCase();

/** Where it arrives: most servers put anna+cinema@ in the inbox of anna@, and Gmail reads a.nna@ as anna@. */
function inboxOf(email: string): string {
  const [name = "", domain = ""] = email.trim().toLowerCase().split("@");
  const [box = ""] = name.split("+");
  return domain === "gmail.com" || domain === "googlemail.com" ? `${box.replaceAll(".", "")}@gmail.com` : `${box}@${domain}`;
}

type About = Omit<GuestNote, "guest" | "owner">;
/** So many messages a day under one key. */
interface Limit {
  readonly key: string;
  readonly most: number;
}
/** The inbox as a hash, because the count outlives the row that had the address. */
const inboxLimit = (kind: Row["kind"], email: string): Limit => ({
  key: `to ${kind} ${createHash("sha256").update(inboxOf(email)).digest("base64url")}`,
  most: A_DAY_PER_ADDRESS,
});
const calendarsLimit = (kind: Row["kind"], owner: string): Limit => ({ key: `for ${kind} ${owner}`, most: TYPED_A_DAY.owner[kind] });
/** An owner books for everybody who phones, so only the limit of their calendars holds for them. */
const typedLimits = ({ kind, calendarOwner, pageId }: Pick<About, "kind" | "calendarOwner" | "pageId">, account: string | null): Limit[] => [
  ...(account === null || account === calendarOwner ? [] : [{ key: `by ${kind} ${account}`, most: TYPED_A_DAY.account }]),
  calendarsLimit(kind, calendarOwner ?? pageId),
];

export function openGuestMail(
  path: string,
  deps: {
    readonly server: MailServer;
    readonly dt: Pick<DeltaT, "bookings">;
    readonly site: string | null;
    /** The address an account was made with, on a site that signs people in by itself and checks none. */
    readonly typedAddressOf?: (account: string) => string | null;
    /** Whose calendar it is now, or undefined for one that is gone. */
    readonly ownerOf?: (calendarId: string) => string | undefined;
    readonly now?: () => number;
    /** Maps a stored account to the one id its person has now (auth-config.ts canonicalPrincipalId). */
    readonly canonicalAccount?: (account: string) => string;
  }
): GuestMail {
  const { server, dt, site, typedAddressOf = () => null, ownerOf = () => undefined, canonicalAccount = (account) => account } = deps;
  const now = deps.now ?? Date.now;
  const last: { stored: Stored } = { stored: fromPieces([]) };
  const pieces = sharedRows(path, guestMailFile, (rows) => {
    const read = new Map(rows.flatMap(([id, row]): [string, Piece][] => {
      const { success, data } = Piece.safeParse(row);
      if (!success) console.error(`${id} in the messages about bookings cannot be read, and is left out.`);
      return success ? [[id, data]] : [];
    }));
    // Only here. The rows keep the ids they have on the disk, so that `write` takes the old ones away.
    last.stored = withAccounts(fromPieces([...read.values()]), canonicalAccount);
    return read;
  });
  const current = (): Stored => {
    pieces.now();
    return last.stored;
  };
  /** As it is now, also when another process has written to it. */
  const kept: Stored = {
    get rows() {
      return current().rows;
    },
    get sent() {
      return current().sent;
    },
    get accounts() {
      return current().accounts;
    },
    get used() {
      return current().used;
    },
  };
  /** When a used-up limit starts again, or null while it has room. */
  const fullUntil = ({ key, most }: Limit): number | null => {
    const used = kept.used[key];
    return used && used.count >= most && now() < used.since + DAY_MS ? used.since + DAY_MS : null;
  };
  const haveRoom = (limits: readonly Limit[]) => limits.every((l) => fullUntil(l) === null);
  /** One more on each of these, without the days that are over. */
  const countedOn = (limits: readonly Limit[]): Stored["used"] => {
    const today = Object.fromEntries(Object.entries(kept.used).filter(([, { since }]) => now() < since + DAY_MS));
    return { ...today, ...Object.fromEntries(limits.map(({ key }) => [key, { since: today[key]?.since ?? now(), count: (today[key]?.count ?? 0) + 1 }])) };
  };
  /** Steps running right now, whose outcome deltat cannot tell yet. */
  const underway = new Set<string>();
  const turn: { running: Promise<void> | null; again: boolean; serverRestsUntil: number } = { running: null, again: false, serverRestsUntil: 0 };

  /** On the disk before anything relies on it. */
  const write = (change: Partial<Stored>): void => {
    const stored = current();
    const [before, after] = [pieces.now(), piecesOf(change)];
    pieces.change(
      [...after].filter(([id, { value }]) => before.get(id)?.value !== value),
      [...before].filter(([id, { part }]) => change[part] && !after.has(id)).map(([id]) => id)
    );
    // Unless it was read again meanwhile, with this change in it.
    if (last.stored === stored) last.stored = { ...stored, ...change };
  };
  /** Only those of `rows` that are still here: one can be erased while it is being sent. */
  const save = (rows: readonly Row[]) => {
    const changed = new Map(rows.map((r) => [r.id, r]));
    write({ rows: kept.rows.map((r) => changed.get(r.id) ?? r) });
  };
  const drop = (rows: readonly Row[], how: "sent" | "not_sent") => {
    const ids = new Set(rows.map((r) => r.id));
    const sent = how === "sent" ? kept.rows.filter((r) => ids.has(r.id)).map(({ id }) => ({ id, at: now() })) : [];
    write({ rows: kept.rows.filter((r) => !ids.has(r.id)), sent: [...kept.sent.filter((s) => s.at > now() - DAY_MS), ...sent] });
  };

  const isOf = (owner: string) => (row: Row) => row.reader.who === "owner" && row.reader.owner === owner;
  /** Rows with the same one go out as one message. */
  const messageOf = ({ id, reader }: Row) => (reader.who === "owner" && reader.digest) || id;
  const accountOf = (account: string) => kept.accounts[account] ?? NEW_ACCOUNT;
  const withChange = (account: string, change: Partial<Account>) => ({ ...kept.accounts, [account]: { ...accountOf(account), ...change } });
  const settingOf = (owner: string): OwnerSetting => {
    const { email, when } = accountOf(owner);
    return { email: email ?? typedAddressOf(owner), confirmed: email !== null, when, guestsWaitUntil: fullUntil(calendarsLimit("booked", owner)) };
  };

  /** What a message about this to this guest counts against. */
  const guestLimits = (about: About, { email, account }: NonNullable<GuestNote["guest"]>, confirmed: boolean): Limit[] => {
    if (confirmed) return about.kind === "cancelled" ? [] : [inboxLimit(about.kind, email)];
    return [inboxLimit(about.kind, email), ...typedLimits(about, account)];
  };

  /** Whether what the message says is so. "unknown" until deltat can tell. */
  async function happened(row: Row): Promise<"yes" | "no" | "unknown"> {
    const found = await dt.bookings.getMany(row.calendarIds, { start: row.start, end: row.end }).catch(() => null);
    if (found === null) return "unknown";
    const standing = row.calendarIds.filter((id) => found[id]?.some((b) => b.label === row.label)).length;
    if (standing === (row.kind === "booked" ? row.calendarIds.length : 0)) return "yes";
    // A cancel that got through only half is finished by whoever tries again.
    const untouched = standing === (row.kind === "booked" ? 0 : row.calendarIds.length);
    return untouched && now() - row.createdAt > NEVER_HAPPENED_MS ? "no" : "unknown";
  }

  /** To an owner whose calendar became somebody else's while this waited. Who books there is none of their business any more. */
  const isForNobody = ({ reader, calendarIds }: Row): boolean =>
    reader.who === "owner" && calendarIds.some((id) => (ownerOf(id) ?? reader.owner) !== reader.owner);

  /** Send one message, made of the rows due for it. False when the mail server cannot be used, and the rest can wait too. */
  async function handle(message: string, due: readonly Row[]): Promise<boolean> {
    const over = due.filter((r) => now() >= r.giveUpAt || r.copies >= MAX_COPIES);
    if (over.length > 0) {
      console.warn(`A message about ${over.length} booking(s) was given up${over.some((r) => r.copies > 0) ? ", but may have arrived" : ""}.`);
      drop(over, "not_sent");
    }
    const so = new Map<string, "yes" | "no" | "unknown">();
    for (const row of due) if (!over.includes(row)) so.set(row.id, await happened(row));
    drop(due.filter((r) => so.get(r.id) === "no" || isForNobody(r)), "not_sent");
    // From what is here now, because rows can be erased and messages switched off at any time.
    const [first, ...rest] = kept.rows.filter((r) => so.get(r.id) === "yes");
    if (!first) return true;
    const news = [first, ...rest];
    const { reader } = first;
    const to = reader.who === "guest" ? reader.email : settingOf(reader.owner).email;
    if (to === null) {
      drop(news, "not_sent");
      return true;
    }

    // What nobody can tell about yet leaves this daily message for one of its own. So the second copy
    // of this one, if there is one, says the same.
    const late = kept.rows
      .filter((r) => messageOf(r) === message && so.get(r.id) !== "yes")
      .flatMap((r) => (r.reader.who === "owner" ? [{ ...r, reader: { ...r.reader, digest: null } }] : []));
    save([...news.map((r) => ({ ...r, copies: r.copies + 1 })), ...late]);
    const outcome = await server.send({
      ...(reader.who === "guest" ? guestMessage(first, reader, { from: server.from, site, now: first.createdAt }) : ownerMessage([first, ...rest], site)),
      to,
      messageId: `<${message.replaceAll(":", ".")}@${server.from.slice(server.from.lastIndexOf("@") + 1)}>`,
    });
    if (outcome === "sent") drop(news, "sent");
    if (outcome === "refused") save(news.map((r) => ({ ...r, refusals: r.refusals + 1, notBefore: now() + waitAfter(r.refusals) })));
    if (outcome === "unclear") save(news.map((r) => ({ ...r, copies: r.copies + 1, notBefore: now() + SERVER_REST_MS })));
    if (outcome === "unreachable") save(news);
    return outcome !== "unreachable";
  }

  async function pass(): Promise<void> {
    if (now() < turn.serverRestsUntil) return;
    const due = kept.rows.filter((r) => !underway.has(r.id) && r.notBefore <= now());
    for (const [message, rows] of Map.groupBy(due, messageOf)) {
      if (await handle(message, rows)) continue;
      turn.serverRestsUntil = now() + SERVER_REST_MS;
      return;
    }
  }

  const run = (): Promise<void> => {
    if (turn.running) {
      turn.again = true;
      return turn.running;
    }
    turn.running = (async () => {
      try {
        do {
          turn.again = false;
          await pass();
        } while (turn.again);
      } finally {
        turn.running = null;
      }
    })();
    return turn.running;
  };

  /** The message in which the owner reads about it, or null when they do not. */
  function forOwner(owner: string, timezone: string): { digest: string | null; notBefore: number; limits: Limit[] } | null {
    const { email, when } = settingOf(owner);
    const waiting = kept.rows.filter(isOf(owner));
    if (email === null || when === "never" || waiting.length >= WAITING_PER_OWNER) return null;
    const single = [{ key: `single ${owner}`, most: SINGLE_A_DAY_PER_OWNER }];
    if (when === "each" && haveRoom(single)) return { digest: null, notBefore: now(), limits: single };
    const notBefore = nextMorning(now(), timezone);
    const open = waiting.find((r) => r.notBefore === notBefore && messageOf(r) !== r.id);
    return { digest: open ? messageOf(open) : `digest:${opaqueRef()}`, notBefore, limits: [] };
  }

  const isKnown = (id: string) => kept.rows.some((r) => r.id === id) || kept.sent.some((s) => s.id === id);

  return {
    on: true,
    reach({ example, ...about }, account) {
      if (example) return noGuestNotes.reach();
      return haveRoom(typedLimits({ kind: "booked", ...about }, account)) ? { kind: "any" } : { kind: "only", email: account === null ? null : accountOf(account).email };
    },
    begin({ guest, owner, example, ...about }) {
      if (example) return noGuestNotes.begin();
      const { calendarOwner, ...what } = about;
      const [guestId, ownerId] = [`${what.kind}:${what.label}`, `owner:${what.kind}:${what.label}`];
      const fresh = { ...what, createdAt: now(), refusals: 0, copies: 0 };
      const added: Row[] = [];
      const counted: Limit[] = [];
      const confirmed = guest !== null && guest.account !== null && sameAddress(accountOf(guest.account).email, guest.email);
      const limits = guest ? guestLimits(about, guest, confirmed) : [];
      if (guest && !isKnown(guestId) && haveRoom(limits)) {
        counted.push(...limits);
        const { email, account, refunded } = guest;
        const hasAccount = account !== null && account !== calendarOwner;
        added.push({ ...fresh, id: guestId, reader: { who: "guest", email, confirmed, hasAccount, refunded }, notBefore: now(), giveUpAt: Math.min(what.end, now() + GIVE_UP_MS) });
      }
      const place = owner && !isKnown(ownerId) ? forOwner(owner.owner, what.timezone) : null;
      if (owner && place) {
        const { digest, notBefore } = place;
        counted.push(...place.limits);
        added.push({ ...fresh, id: ownerId, reader: { who: "owner", ...owner, digest }, notBefore, giveUpAt: notBefore + GIVE_UP_MS });
      }
      if (added.length > 0 && kept.rows.length + added.length <= MAX_ROWS) {
        try {
          write({ rows: [...kept.rows, ...added], used: countedOn(counted) });
        } catch (err) {
          // A full disk must not stop anyone from booking or cancelling.
          console.error(`A message about a booking could not be written down: ${String(err)}`);
        }
      }
      const ids = [guestId, ownerId].filter(isKnown);
      ids.forEach((id) => underway.add(id));
      return {
        willSend: ids.includes(guestId),
        done: () => {
          ids.forEach((id) => underway.delete(id));
          void run().catch((err: unknown) => console.error(`Messages about bookings could not be sent: ${String(err)}`));
        },
      };
    },
    run,
    owners: {
      get: settingOf,
      choose(owner, when) {
        write({ accounts: withChange(owner, { when }), ...(when === "never" && { rows: kept.rows.filter((r) => !isOf(owner)(r)) }) });
      },
    },
    signedIn(account, email) {
      if (accountOf(account).email !== email) write({ accounts: withChange(account, { email }) });
    },
    erase(email) {
      const accounts = Object.keys(kept.accounts).filter((a) => sameAddress(accountOf(a).email, email));
      const isAbout = ({ reader }: Row) =>
        reader.who === "guest" ? sameAddress(reader.email, email) : sameAddress(reader.guestEmail, email) || sameAddress(settingOf(reader.owner).email, email);
      const theirs = kept.rows.filter(isAbout);
      const counts = [inboxLimit("booked", email), inboxLimit("cancelled", email)].map((l) => l.key);
      if (theirs.length + accounts.length > 0 || counts.some((key) => kept.used[key])) {
        write({
          used: Object.fromEntries(Object.entries(kept.used).filter(([key]) => !counts.includes(key))),
          rows: kept.rows.filter((r) => !theirs.includes(r)),
          accounts: { ...kept.accounts, ...Object.fromEntries(accounts.map((a) => [a, { ...accountOf(a), email: null }])) },
        });
      }
      return theirs.length;
    },
  };
}
