import { ulid } from "ulid";
import { classifyRefusal, counterOffer, type DeltaT } from "@open-deltat/client";
import { isOwnersOnly, normalizeBookableName, resourceIdsOf, type BookableRecord, type BookableRegistry } from "./public-bookables";
import { minutesOf, weekToRanges, type WeekHours } from "../examples/builder/schedule";
import { NOT_HELD_UNSAVED, bookHeld } from "./book-held";
import { calendarUid, opaqueRef, withWho, type BookingDetailsStore, type BookingWithWho } from "./booking-details";
import { fullMeanwhile, inTurn, limitRefusal, openingNow, type CountDeps } from "./booking-limits";
import {
  CEILINGS,
  RULES_UNREAD,
  askedOf,
  booksAtOnceFrom,
  checkFilled,
  emailSchema,
  needsAccount,
  needsApproval,
  openingOf,
  timeRefusal,
  type CancelRule,
  type Opening,
  type Refusal,
  type Told,
} from "./booking-rules";
import { takenAway } from "./closing";
import { releaseForSure } from "./commit-outcome";
import { describeInstant } from "./describe-time";
import { withinShares } from "./fair-share";
import { mostTogetherAt } from "./floor-plan";
import { aboutCalendars, tellOwner, type GuestNotes } from "./guest-mail";
import type { OpenHold, OpenHolds } from "./open-holds";
import { isList } from "./people-list";
import { freeTimeOf } from "./free-time";
import { isPlace, offersTime } from "./place-times";
import { LIMITS } from "./site-limits";
import type { Slot } from "./slots";

// Everything the public bookable feature does once a bookable exists, with its two dependencies
// passed in: list slots, hold, book, release, and the manage-link writes (rename, delete, bookings).
// The server actions are a thin edge on top that supplies the live deltat and registry and applies
// rate limiting. Creating a calendar is not here but in my-calendars.ts.

export interface BookableDeps {
  dt: DeltaT;
  registry: BookableRegistry;
  now?: () => number;
}

const nowOf = ({ now }: Pick<BookableDeps, "now">): number => (now ?? Date.now)();

export type Outcome<T> = { ok: true; value: T } | Refusal;

/** Server-assigned, per MCP-T7: long enough to survive someone leaving to check with a colleague. */
export const HOLD_TTL_MS = 5 * 60_000;

/** Where a card has to be typed and the bank may ask for a confirmation. */
export const PAID_HOLD_TTL_MS = 10 * 60_000;

export const ALLOWED_SLOT_MINUTES = LIMITS.slotMinutes;

/** Six blocks a day, a cinema screen with its showings. Uncapped, one form post becomes tens of thousands of rules. */
const MAX_WEEK_RANGES = 42;

export function isKnownTimeZone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/**
 * The single guarded gate from a weekly-hours shape to open-hour ranges, shared by the create path
 * and the owned-availability edit path so neither can drift from the other's bounds: at least one
 * block, at most MAX_WEEK_RANGES (one form post must not become tens of thousands of rules), and
 * every time readable as HH:MM. Timezone is validated by the caller.
 */
export function validateWeek(
  week: WeekHours
): Outcome<{ dow: number; startTime: string; endTime: string }[]> {
  const ranges = weekToRanges(week);
  if (ranges.length === 0) {
    return { ok: false, error: "Open at least one block of hours, or nobody can book anything." };
  }
  if (ranges.length > MAX_WEEK_RANGES) {
    return { ok: false, error: `That is more than ${MAX_WEEK_RANGES} blocks of open hours in a week.` };
  }
  if (ranges.some((r) => minutesOf(r.startTime) === null || minutesOf(r.endTime) === null)) {
    return { ok: false, error: "Those opening times are not readable as HH:MM." };
  }
  return { ok: true, value: ranges };
}

/** The name rules live in the registry module and throw; this surface answers in results. */
function validateName(raw: string): Outcome<string> {
  try {
    return { ok: true, value: normalizeBookableName(raw) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "That name will not work." };
  }
}

export async function renameBookable(
  deps: BookableDeps,
  id: string,
  manageKey: string,
  name: string
): Promise<Outcome<BookableRecord>> {
  // Authorize before validating: an unauthorized caller learns nothing about the name rules.
  if (!deps.registry.authorize(id, manageKey)) {
    return { ok: false, error: "That manage link does not open this bookable." };
  }
  const validated = validateName(name);
  if (!validated.ok) return validated;

  const renamed = deps.registry.rename(id, manageKey, validated.value);
  if (!renamed) return { ok: false, error: "That manage link does not open this bookable." };
  // deltat keeps its own copy of the name, so the two would drift and every read that goes to the
  // database rather than the registry would show the old one.
  await deps.dt.resources.update(id, { name: renamed.name });
  return { ok: true, value: renamed };
}

export async function deleteBookable(
  deps: BookableDeps,
  id: string,
  manageKey: string
): Promise<Outcome<null>> {
  if (!deps.registry.authorize(id, manageKey)) {
    return { ok: false, error: "That manage link does not open this bookable." };
  }
  // deltat first: if this throws, the registry entry survives and the owner can retry. The reverse
  // order would strand the resource with nobody holding a key to it.
  await deps.dt.resources.delete(id);
  deps.registry.unregister(id, manageKey);
  return { ok: true, value: null };
}

/** What a list of times is made of: the free time, the turnover between two, and when they may begin (booking-rules.ts isOpenAt). */
export interface OpenTime {
  readonly turnoverMinutes: number;
  readonly spans: Slot[];
  readonly opening: Opening;
}

export const NOTHING_OPEN: OpenTime = { turnoverMinutes: 0, spans: [], opening: { from: 0, until: 0, full: [] } };

/**
 * The free time on a calendar for `account` (null for someone signed out), from `start` on and as far
 * ahead as its rules go. The free time is not cut to the rules, because times are counted from it.
 */
export async function openTime(deps: BookableDeps, id: string, start: number, end: number, account: string | null): Promise<OpenTime> {
  const record = deps.registry.get(id);
  if (!record || record.notOpenYet || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) return NOTHING_OPEN;
  const now = nowOf(deps);
  const opening = await openingNow(deps.dt, record, ownsAll(deps.registry, [id], account), now, { start, end });
  // One slot more, for the last time that begins before the end.
  const until = Math.min(end, opening.until + record.slotMinutes * 60_000);
  if (until <= start) return { ...NOTHING_OPEN, opening };
  return { ...(await freeTimeOf(deps.dt, id, { start, end: until }, now)), opening };
}

/**
 * A calendar whose owner approves each meeting takes requests, never direct holds or bookings.
 * Checked here, where every hold and commit path passes, rather than only in the UI.
 */
export const REQUESTS_ONLY = "This calendar takes meeting requests: ask for a time and the owner confirms it.";

/** Why a time that starts then has to be asked for by somebody who decides at `at`, or null. */
function approvalRefusal(calendar: BookableRecord, start: number, at: number): Refusal | null {
  if (!needsApproval(calendar, start, at)) return null;
  if (calendar.bookingMode === "request") return { ok: false, error: REQUESTS_ONLY };
  const from = describeInstant(booksAtOnceFrom(calendar, at), calendar.timezone);
  return { ok: false, error: `The owner approves what starts this soon: ask for this time as a meeting request, or pick one from ${from} on, which books at once.` };
}

/**
 * Whether placing a hold here needs an account the caller does not have. Reading the schedule is
 * always public; booking can require sign-in. Every hold path asks this.
 */
export function holdNeedsSignIn(
  record: Parameters<typeof needsAccount>[0] | undefined,
  signedIn: boolean
): boolean {
  return record !== undefined && needsAccount(record) && !signedIn;
}

/** Brought over from elsewhere, whose old one still takes the bookings (lib/import), or made for somebody who has not taken it over (handover-service.ts). */
export const NOT_OPEN_YET = "Nobody can book here yet: this calendar is not open.";

/** Until it opens, such a calendar exists only for its owner, and an example always does. Everybody else gets the answer for an id there is nothing by. */
export const isHiddenFrom = (registry: Pick<BookableRegistry, "ownerOf">, record: Pick<BookableRecord, "id" | "notOpenYet" | "example">, account: string | null): boolean =>
  isOwnersOnly(record) && !ownsAll(registry, [record.id], account);

/** The code the booking page turns into a sign-in button (booker-refusal.ts). */
export const SIGN_IN_REQUIRED = { ok: false, error: "SIGN_IN_REQUIRED" } as const;

export interface HoldDeps extends BookableDeps {
  openHolds: OpenHolds;
  details: BookingDetailsStore;
}

/** Whether a calendar's times are paid by card here (purchase-service.ts). */
export interface PaidCalendars {
  takesPayment(calendarId: string): boolean;
}

/** What holding a time and booking it free of charge ask besides: is it paid by card, and what else the person waits for. */
export interface LimitedHoldDeps extends HoldDeps, Pick<CountDeps, "requests"> {
  payments: PaidCalendars;
}

/** The price is for one slot, so a paid time is exactly one: never ten hours at the price of one. */
export function isOneSlot(record: Pick<BookableRecord, "slotMinutes">, start: number, end: number): boolean {
  return end - start === record.slotMinutes * 60_000;
}
export const NOT_ONE_SLOT = "That is not one of the times offered here. Pick one from the list.";

/** With a plan, people book its tables or seats. A booking on the calendar itself would block none of them. */
export const PICK_FROM_PLAN = "Pick what you want to book on the plan.";
const pickFrom = (records: readonly BookableRecord[]): string => (records.some((r) => isList(r.floor)) ? "Pick a person or a room here first." : PICK_FROM_PLAN);
export const CHANGED_BY_OWNER = "The owner is changing this right now, so nothing was held. Look again in a moment.";

export const holdSlot = (
  deps: LimitedHoldDeps,
  id: string,
  start: number,
  end: number,
  account: string | null
) => holdTogether(deps, [id], start, end, account);

export const GONE = { ok: false, error: "That bookable no longer exists." } as const;
const NOT_CHECKED = { ok: false, error: "That time could not be checked just now. Try again." } as const;

/** Whether all of these are this account's own calendars, tables or seats. */
export const ownsAll = (registry: Pick<BookableRegistry, "ownerOf">, ids: readonly string[], account: string | null): boolean =>
  account !== null && ids.every((id) => registry.ownerOf(id) === account);

/** What a hold that is one too many is answered with. */
function holdLimitRefusal(refused: Extract<ReturnType<OpenHolds["open"]>, { ok: false }>, now: number): Refusal {
  switch (refused.why) {
    case "site": {
      const minutes = Math.max(1, Math.ceil((refused.freeAt - now) / 60_000));
      const wait = minutes === 1 ? "a minute" : `${minutes} minutes`;
      return { ok: false, error: `You are already holding ${CEILINGS.holdsPerAccount} times. Book one or go back from it, or try again in ${wait}.` };
    }
    case "together":
      return { ok: false, error: `One person can hold ${refused.most} here at a time, counting what you already hold. Pick fewer, or ask the owner.` };
    case "not_written":
      return NOT_HELD_UNSAVED;
  }
}

/**
 * Write a hold down if the calendar's limits leave room for it, or say why not. In the calendar's turn,
 * and by the rules as they are when that comes. The owner fills their own calendar for the guests who
 * phone, so only what one account can hold and one calendar can keep on the site stops them.
 */
const openWithinLimits = (deps: LimitedHoldDeps, calendarId: string, hold: OpenHold, isOwner: boolean): Promise<{ ok: true } | Refusal> =>
  inTurn(calendarId, async () => {
    const calendar = deps.registry.get(calendarId);
    if (!calendar) return GONE;
    if (!isOwner) {
      const refused = await limitRefusal(deps, calendar, hold, nowOf(deps)).catch(() => NOT_CHECKED);
      if (refused) return refused;
    }
    const plan = !isOwner && isPlace(calendar) ? { ids: resourceIdsOf(calendar), together: mostTogetherAt(calendar) } : undefined;
    const opened = await withinShares(deps, calendar, isOwner ? null : hold.account, nowOf(deps), () => deps.openHolds.open(hold, plan)).catch(() => NOT_CHECKED);
    if (!opened.ok) return opened;
    return opened.value.ok ? opened.value : holdLimitRefusal(opened.value, nowOf(deps));
  });

/**
 * Hold one time on every one of `ids`, or on none: a calendar, or several tables or seats of one plan.
 * `account` is the verified principal who asks, or null for someone signed out. The one hold id that
 * comes back stands for all of them.
 */
export async function holdTogether(
  deps: LimitedHoldDeps,
  ids: readonly string[],
  start: number,
  end: number,
  account: string | null
): Promise<Outcome<{ holdId: string; expiresAt: number; cancel: CancelRule }>> {
  if (ids.length > CEILINGS.together) return { ok: false, error: `At most ${CEILINGS.together} can be booked together.` };
  if (new Set(ids).size !== ids.length) return { ok: false, error: "The same one is picked twice." };
  const records = ids.map((one) => deps.registry.get(one)).filter((r) => r !== undefined);
  const [record] = records;
  if (!record || records.length !== ids.length || records.some((r) => isHiddenFrom(deps.registry, r, account))) return GONE;
  if (records.some((r) => r.notOpenYet)) return { ok: false, error: NOT_OPEN_YET };
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return { ok: false, error: "That is not a valid span of time." };
  }
  const now = nowOf(deps);
  const isOwner = ownsAll(deps.registry, ids, account);
  const toAskFor = isOwner ? null : approvalRefusal(record, start, now);
  if (toAskFor) return toAskFor;
  if (records.some((r) => r.floor)) return { ok: false, error: pickFrom(records) };
  if (records.some((r) => holdNeedsSignIn(r, account !== null))) return SIGN_IN_REQUIRED;
  const paid = ids.some((one) => deps.payments.takesPayment(one));
  const place = record.partOf === null ? undefined : deps.registry.get(record.partOf);
  // Asked here and nowhere later: what is stored about a group does not say that it is one place.
  if (records.length > 1 && (!isPlace(place) || records.some((r) => r.partOf !== place.id))) {
    return { ok: false, error: "Only what is on the same calendar can be booked together." };
  }
  const calendar = isPlace(place) ? place : record;
  const notThen = timeRefusal(calendar, openingOf(calendar, isOwner, now), start, now);
  if (notThen) return notThen;
  const offered = start >= now && (await offersTime(deps.dt, calendar, records, { start, end }, now).catch(() => null));
  if (offered === null) return NOT_CHECKED;
  if (!offered) return { ok: false, error: NOT_ONE_SLOT };

  // The expiry is ours to set, never the caller's: a client-chosen expiry is a client-chosen squat.
  const expiresAt = nowOf(deps) + (paid ? PAID_HOLD_TTL_MS : HOLD_TTL_MS);
  const hold: OpenHold = {
    holdId: ulid(),
    calendarId: record.id,
    start,
    end,
    expiresAt,
    account,
    more: records.slice(1).map((r) => ({ calendarId: r.id, holdId: ulid(), bookingId: ulid() })),
    label: opaqueRef(),
    heldAt: now,
    cancel: isOwner ? { kind: "always" } : calendar.rules.cancel,
    isPaying: false,
  };
  const opened = await openWithinLimits(deps, calendar.id, hold, isOwner);
  if (!opened.ok) return opened;

  try {
    // deltat rejects the hold outright if the span is already taken, which is the real
    // double-booking guard. One statement, so a group is held in full or not at all.
    await deps.dt.holds.placeMany([hold, ...hold.more].map((h) => ({ id: h.holdId, resourceId: h.calendarId, start, end, expiresAt })));
    if (!(await takenAway(deps, ids, hold))) return { ok: true, value: { holdId: hold.holdId, expiresAt, cancel: hold.cancel } };
    await giveBack(deps, hold);
    return { ok: false, error: CHANGED_BY_OWNER, isTaken: true };
  } catch (err) {
    await giveBack(deps, hold);
    return { ok: false, error: holdRefusalText(err, ids.length > 1), ...(classifyRefusal(err).code === "CONFLICT" && { isTaken: true }) };
  }
}

/** Release all of a hold. It stops counting only once deltat has said that every part is gone. */
async function giveBack(deps: HoldDeps, hold: Pick<OpenHold, "holdId" | "more">): Promise<void> {
  const gone = await Promise.all([hold, ...hold.more].map((h) => releaseForSure(deps.dt, h.holdId)));
  if (gone.every((yes) => yes)) deps.openHolds.close(hold.holdId);
}

/** A hold deltat refused, as the person or agent reads it. It claims no reason the server did not give. */
export function holdRefusalText(err: unknown, several = false): string {
  if (several) return "At least one of them is not free any more, so none was held. Look again and pick others.";
  switch (counterOffer(err)?.blockedBy) {
    case "hold":
      return "Someone else is holding that time right now. Pick another, or try again in a few minutes: a hold runs out on its own.";
    case "booking":
      return "That time is already booked. Pick another.";
    default:
      return "That time could not be held. Pick another.";
  }
}

/** An optional email as typed: blank is none; anything else must have the shape of one address. */
export function bookerEmail(raw: string | null | undefined): Outcome<string | null> {
  const read = emailSchema("optional").safeParse(raw);
  return read.success ? { ok: true, value: read.data } : { ok: false, error: read.error.issues[0]?.message ?? "That email does not look right." };
}

/** One answer for a hold that ran out, was never placed or is someone else's, so it reveals nothing. */
export const HOLD_GONE = { ok: false, error: "That hold is not open any more. Pick the time again.", isLost: true } as const;
/** deltat did not say whether it booked. */
export const MAYBE_BOOKED = "We could not confirm that booking, and it may have gone through. Ask the owner before you book again.";

/**
 * Everything that must be true before a hold may become a booking, for free or paid: the calendar
 * books directly, the hold is open and this caller's, and all it asks for is there. What it asks for is
 * what it asks now. When, and how many one person can have, was settled when the time was held and is not
 * asked again. Whether the day is full meanwhile is asked next (bookedInTurn).
 *
 * A hold placed by an account is booked by that account only. A visitor's hold has no account: its
 * id, 80 random bits handed only to the browser that placed it, is all there is to check.
 */
export function bookableHold(...asked: Parameters<typeof checkHold>): ReturnType<typeof checkHold> {
  const checked = checkHold(...asked);
  // What is missing can be filled in. Everything else stays in the way however often they try.
  return checked.ok || checked.fields ? checked : { ...checked, isLost: true };
}

function checkHold(
  deps: HoldDeps,
  id: string,
  holdId: string,
  bookedBy: string,
  email: string | null,
  account: string | null,
  answers?: unknown
): Outcome<{ records: BookableRecord[]; hold: OpenHold; told: Told }> {
  const record = deps.registry.get(id);
  if (!record) return GONE;
  const isOwner = ownsAll(deps.registry, [id], account);
  if (!isOwner && record.rulesUnread) return RULES_UNREAD;
  if (!isOwner && record.bookingMode === "request") return { ok: false, error: REQUESTS_ONLY };
  if (record.floor) return { ok: false, error: pickFrom([record]) };
  if (holdNeedsSignIn(record, account !== null)) return SIGN_IN_REQUIRED;

  const hold = deps.openHolds.get(holdId);
  if (!hold || hold.calendarId !== id) return HOLD_GONE;
  const records = [record, ...hold.more.flatMap((m) => deps.registry.get(m.calendarId) ?? [])];
  if (records.length !== hold.more.length + 1) return GONE;
  // The second half covers a visitor's hold from before the owner asked for sign-in or set a price.
  if (hold.account !== account && (hold.account !== null || records.some(needsAccount))) return HOLD_GONE;
  // Held before the owner began to approve what starts soon. Counted from the hold, so that nobody is
  // refused because they took two minutes to fill in the form.
  const toAskFor = isOwner ? null : approvalRefusal(record, hold.start, hold.heldAt);
  if (toAskFor) return toAskFor;

  const told = checkFilled(askedOf(record.rules, isOwner), { name: bookedBy, email, answers });
  return told.ok ? { ok: true, value: { records, hold, told: told.value } } : told;
}

/** What the person who booked is told, and what their calendar file is made from. */
export interface Booked {
  readonly bookingId: string;
  readonly calendarUid: string;
  /** "Trattoria, Table 4, Table 5". */
  readonly title: string;
  /** Whether a confirmation goes to the address they gave. */
  readonly mailed: boolean;
}

/**
 * Book all that was held together, or nothing, for the person who held it. The kernel gets an opaque
 * label and nothing about the person (NOT-02, GAP-02); their name, email and account go to
 * booking-details, written before the kernel booking (book-held.ts). So are the messages to them and to
 * the owner (guest-mail.ts); `mailed` says whether they get one.
 *
 * One at a time for each hold: of two confirms at once, the refused one would otherwise close the hold
 * while the other is still booking it, and for a moment it would count as neither held nor booked.
 */
export const commitHold = (...asked: Parameters<typeof checkAndCommit>): ReturnType<typeof checkAndCommit> => inTurn(asked[2], () => checkAndCommit(...asked));

async function checkAndCommit(
  deps: LimitedHoldDeps & { mail: GuestNotes },
  id: string,
  holdId: string,
  bookedBy: string,
  email: string | null,
  account: string | null,
  answers?: unknown
): Promise<Outcome<Booked>> {
  const checked = bookableHold(deps, id, holdId, bookedBy, email, account, answers);
  if (!checked.ok) return checked;
  const { hold, records } = checked.value;
  // Here, where every free booking passes, so no caller can leave the payment out.
  if (records.some((r) => deps.payments.takesPayment(r.id))) return { ok: false, error: "This time is paid by card. Pay for it to book it." };
  return bookedInTurn(deps, hold, () => deps.openHolds.whileBooking(holdId, () => commitNow(deps, checked.value)));
}

/**
 * Do `book` with a held time, unless others took the last place on its day or in its week since it was
 * held. `book` books it, or begins its card payment. In the calendar's turn, so that of many at once
 * each counts those before it. The owner is not bound by it. The hold of whoever is too late is given back.
 */
export async function bookedInTurn<T>(deps: HoldDeps, hold: OpenHold, book: () => Promise<Outcome<T>>): Promise<Outcome<T>> {
  if (ownsAll(deps.registry, [hold.calendarId], hold.account)) return book();
  const calendarId = deps.registry.get(hold.calendarId)?.partOf ?? hold.calendarId;
  const rules = deps.registry.get(calendarId)?.rules;
  // Nothing to count, so nobody waits for anybody.
  if (rules && rules.bookingsPerDay === null && rules.bookingsPerWeek === null) return book();
  return inTurn(calendarId, async () => {
    const calendar = deps.registry.get(calendarId);
    if (!calendar) return { ...GONE, isLost: true };
    const refused = await fullMeanwhile(deps, calendar, hold, nowOf(deps)).catch(() => NOT_CHECKED);
    if (!refused) return book();
    // It only could not be checked, so the same hold can be confirmed again.
    if (refused === NOT_CHECKED) return refused;
    await giveBack(deps, hold);
    return { ...refused, isLost: true };
  });
}

/** Book a hold that may be booked. */
async function commitNow(
  deps: LimitedHoldDeps & { mail: GuestNotes },
  { hold, told, records }: Extract<ReturnType<typeof bookableHold>, { ok: true }>["value"]
): Promise<Outcome<Booked>> {
  const { holdId, calendarId: id, start, end, more, label, cancel } = hold;
  const { name, email: mail } = told;
  const calendarIds = records.map((r) => r.id);
  const about = aboutCalendars(deps.registry, calendarIds);
  const message = deps.mail.begin({
    ...{ kind: "booked", label, start, end, ...about },
    guest: mail === null ? null : { email: mail, account: hold.account, refunded: false },
    owner: tellOwner(deps.registry.ownerOf(id), { account: hold.account, name, email: mail }),
  });
  try {
    const byOwner = hold.account !== null && hold.account === about.calendarOwner;
    const guestUntold = !message.willSend && (byOwner || deps.mail.ownersOnly === true);
    const who = { account: hold.account, name, email: mail, note: null, answers: told.answers, cancel, source: "web", createdAt: nowOf(deps), guestUntold, holdId } as const;
    const outcome = await bookHeld(deps, { resourceId: id, holdId, start, end, label, more }, who);
    if (outcome.kind === "not_written") return outcome.refusal;
    if (outcome.kind === "unknown") {
      // deltat may still have the hold, so it keeps counting, and confirming again can still succeed.
      return { ok: false, error: MAYBE_BOOKED };
    }
    // Only now, so that a limit per person counts it as held until it is booked.
    deps.openHolds.close(holdId);
    if (outcome.kind === "not_booked") return HOLD_GONE;
    const { bookingId } = outcome;
    return { ok: true, value: { bookingId, calendarUid: calendarUid({ id: bookingId, label }), title: about.title, mailed: message.willSend } };
  } finally {
    message.done();
  }
}

/**
 * Give a slot back before the TTL does.
 *
 * Not required for correctness: an abandoned hold expires on its own, which is the whole point of
 * modelling a negotiation as expiring state. This returns the slot in seconds instead of minutes
 * when someone changes their mind in front of us.
 *
 * It asks for no account: the page's last message as it closes may come after the session ran out,
 * and refusing it would keep the time off sale for nobody.
 */
export async function releaseHold(deps: HoldDeps, id: string, holdId: string): Promise<void> {
  if (!deps.registry.get(id)) return;
  await giveBack(deps, deps.openHolds.get(holdId) ?? { holdId, more: [] });
}

/** The owner's view of who booked. Gated on the manage key: the public page must never list this. */
export async function listBookings(
  deps: BookableDeps & { details: BookingDetailsStore },
  id: string,
  manageKey: string,
  window: { start: number; end: number }
): Promise<Outcome<BookingWithWho[]>> {
  if (!deps.registry.authorize(id, manageKey)) {
    return { ok: false, error: "That manage link does not open this bookable." };
  }
  return { ok: true, value: await withWho(deps.details, await deps.dt.bookings.get(id, window)) };
}
