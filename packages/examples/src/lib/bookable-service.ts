import { ulid } from "ulid";
import { counterOffer, type DeltaT } from "@open-deltat/client";
import { normalizeBookableName, type BookableRecord, type BookableRegistry } from "./public-bookables";
import { requireDisplayText } from "./display-text";
import { minutesOf, weekToRanges, type WeekHours } from "../examples/builder/schedule";
import { calendarUid, opaqueRef, withWho, type BookingDetailsStore, type BookingWithWho } from "./booking-details";
import { takenAway } from "./closing";
import { commitAndConfirm, releaseForSure } from "./commit-outcome";
import { MAX_TOGETHER, mostHeldAt } from "./floor-plan";
import { aboutCalendars, tellOwner, type GuestNotes } from "./guest-mail";
import { MAX_OPEN_HOLDS, type OpenHold, type OpenHolds } from "./open-holds";
import { freeTimeOf } from "./free-time";
import { isPlace, offersTime } from "./place-times";
import type { Slot } from "./slots";

// Everything the public bookable feature does once a bookable exists, with its two dependencies
// passed in: list slots, hold, book, release, and the manage-link writes (rename, delete, bookings).
// The server actions are a thin edge on top that supplies the live deltat and registry and applies
// rate limiting. Creating a bookable is not here: calendars are created only through the hosted MCP
// (my-calendars.ts).

export interface BookableDeps {
  dt: DeltaT;
  registry: BookableRegistry;
}

export type Outcome<T> = { ok: true; value: T } | { ok: false; error: string };

/** How far ahead a new bookable's open hours are written as concrete rules. */
export const HORIZON_DAYS = 60;

/** Matches the horizon, with slack for a timezone-shifted month view and for slotReadStart (slots.ts). */
export const MAX_QUERY_WINDOW_MS = 63 * 24 * 60 * 60 * 1000;

/** Server-assigned, per MCP-T7: long enough to survive someone leaving to check with a colleague. */
export const HOLD_TTL_MS = 5 * 60_000;

/** Where a card has to be typed and the bank may ask for a confirmation. */
export const PAID_HOLD_TTL_MS = 10 * 60_000;

export const ALLOWED_SLOT_MINUTES: readonly number[] = [15, 30, 60, 90, 120, 150, 180];

/** Six blocks a day, a cinema screen with its showings. Uncapped, one form post becomes tens of thousands of rules. */
const MAX_WEEK_RANGES = 42;

const MAX_BOOKER_NAME_LENGTH = 60;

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

/** The free time on a calendar, and the turnover its times are counted with (offered-times.ts). */
export async function openTime(
  deps: BookableDeps,
  id: string,
  start: number,
  end: number
): Promise<{ turnoverMinutes: number; spans: Slot[] }> {
  const record = deps.registry.get(id);
  if (!record || record.notOpenYet || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) return { turnoverMinutes: 0, spans: [] };
  // Clamp rather than reject: a client asking for a wider window gets the window we will serve, and
  // the per-resource sweep never runs over an unbounded span.
  return freeTimeOf(deps.dt, id, { start, end: Math.min(end, start + MAX_QUERY_WINDOW_MS) }, Date.now());
}

/**
 * A calendar whose owner approves each meeting takes requests, never direct holds or bookings.
 * Checked here, where every hold and commit path passes, rather than only in the UI.
 */
export const REQUESTS_ONLY = "This calendar takes meeting requests: ask for a time and the owner confirms it.";

/**
 * Whether holds and bookings here belong to an account: the owner asked for sign-in, or the time
 * costs money. Something a person pays for has to be theirs, so a price needs no second switch.
 */
export function needsAccount(record: Pick<BookableRecord, "requireLoginToBook" | "priceCents">): boolean {
  return record.requireLoginToBook || (record.priceCents ?? 0) > 0;
}

/**
 * Whether placing a hold here needs an account the caller does not have. Reading the schedule is
 * always public; booking can require sign-in. Every hold path asks this, including the /ws bridge,
 * which cannot see the site session and so always asks as signed out.
 */
export function holdNeedsSignIn(
  record: Pick<BookableRecord, "requireLoginToBook" | "priceCents"> | undefined,
  signedIn: boolean
): boolean {
  return record !== undefined && needsAccount(record) && !signedIn;
}

/** A calendar brought over from elsewhere, whose old one still takes the bookings (lib/import). */
export const NOT_OPEN_YET = "Nobody can book here yet: this calendar is still moving over from another one. Book the way you did before.";

/** Until it opens, such a calendar exists only for its owner. Everybody else gets the answer for an id there is nothing by. */
export const isHiddenFrom = (registry: Pick<BookableRegistry, "ownerOf">, { id, notOpenYet }: Pick<BookableRecord, "id" | "notOpenYet">, account: string | null): boolean =>
  notOpenYet !== null && !ownsAll(registry, [id], account);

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

/** The price is for one slot, so a paid time is exactly one: never ten hours at the price of one. */
export function isOneSlot(record: Pick<BookableRecord, "slotMinutes">, start: number, end: number): boolean {
  return end - start === record.slotMinutes * 60_000;
}
export const NOT_ONE_SLOT = "That is not one of the times offered here. Pick one from the list.";

/** With a plan, people book its tables or seats. A booking on the calendar itself would block none of them. */
export const PICK_FROM_PLAN = "Pick a table or a seat on the plan.";
export const CHANGED_BY_OWNER = "The owner is changing this right now, so nothing was held. Look again in a moment.";

export const holdSlot = (
  deps: HoldDeps & { payments: PaidCalendars },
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

/** How many of these tables or seats the account has booked in that time. */
async function countBooked(deps: HoldDeps, account: string, ids: readonly string[], span: Slot): Promise<number> {
  const theirs = new Set((await deps.details.forAccount(account)).filter((d) => ids.includes(d.calendarId)).map((d) => d.bookingId));
  if (theirs.size === 0) return 0;
  return Object.values(await deps.dt.bookings.getMany([...ids], span)).flat().filter((b) => theirs.has(b.id)).length;
}

/**
 * Hold one time on every one of `ids`, or on none: a calendar, or several tables or seats of one plan.
 * `account` is the verified principal who asks, or null for someone signed out. The one hold id that
 * comes back stands for all of them.
 */
export async function holdTogether(
  deps: HoldDeps & { payments: PaidCalendars },
  ids: readonly string[],
  start: number,
  end: number,
  account: string | null
): Promise<Outcome<{ holdId: string; expiresAt: number }>> {
  if (ids.length > MAX_TOGETHER) return { ok: false, error: `At most ${MAX_TOGETHER} can be booked together.` };
  if (new Set(ids).size !== ids.length) return { ok: false, error: "The same one is picked twice." };
  const records = ids.map((one) => deps.registry.get(one)).filter((r) => r !== undefined);
  const [record] = records;
  if (!record || records.length !== ids.length || records.some((r) => isHiddenFrom(deps.registry, r, account))) return GONE;
  if (record.bookingMode === "request") return { ok: false, error: REQUESTS_ONLY };
  if (records.some((r) => r.floor)) return { ok: false, error: PICK_FROM_PLAN };
  if (records.some((r) => r.notOpenYet)) return { ok: false, error: NOT_OPEN_YET };
  if (records.some((r) => holdNeedsSignIn(r, account !== null))) return SIGN_IN_REQUIRED;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return { ok: false, error: "That is not a valid span of time." };
  }
  const paid = ids.some((one) => deps.payments.takesPayment(one));
  const place = record.partOf === null ? undefined : deps.registry.get(record.partOf);
  // Asked here and nowhere later: what is stored about a group does not say that it is one place.
  if (records.length > 1 && (!isPlace(place) || records.some((r) => r.partOf !== place.id))) {
    return { ok: false, error: "Only tables or seats on the same plan can be booked together." };
  }
  const now = Date.now();
  const offered = start >= now && (await offersTime(deps.dt, isPlace(place) ? place : record, { start, end }, now).catch(() => null));
  if (offered === null) return NOT_CHECKED;
  if (!offered) return { ok: false, error: NOT_ONE_SLOT };

  // The expiry is ours to set, never the caller's: a client-chosen expiry is a client-chosen squat.
  const expiresAt = Date.now() + (paid ? PAID_HOLD_TTL_MS : HOLD_TTL_MS);
  const hold: OpenHold = {
    holdId: ulid(),
    calendarId: record.id,
    start,
    end,
    expiresAt,
    account,
    more: records.slice(1).map((r) => ({ calendarId: r.id, holdId: ulid(), bookingId: ulid() })),
  };
  // An owner fills the tables of their own place for the guests who phone.
  const onPlan = isPlace(place) && !ownsAll(deps.registry, ids, account) ? place.floor.items.map((i) => i.id) : null;
  const most = mostHeldAt(onPlan?.length ?? 0);
  const opened = deps.openHolds.open(hold, onPlan ? { ids: onPlan, most } : undefined);
  if (!opened.ok) {
    const minutes = Math.max(1, Math.ceil((opened.freeAt - Date.now()) / 60_000));
    const wait = minutes === 1 ? "a minute" : `${minutes} minutes`;
    const error =
      opened.why === "holds"
        ? `You are already holding ${MAX_OPEN_HOLDS} times. Book one or go back from it, or try again in ${wait}.`
        : `One person can hold ${most} here at a time, counting what you already hold. Pick fewer, or ask the owner.`;
    return { ok: false, error };
  }
  if (onPlan && account !== null) {
    // Read once the hold is written down: of several holds at once, each then counts the others, held or booked.
    const booked = await countBooked(deps, account, onPlan, { start, end }).catch(() => null);
    const heldThen = opened.mine.filter((h) => h.start < end && h.end > start).flatMap((h) => [h, ...h.more]);
    const refused =
      booked === null
        ? NOT_CHECKED
        : booked + heldThen.filter((h) => onPlan.includes(h.calendarId)).length > most
          ? ({ ok: false, error: `One person can have ${most} here at the same time, counting what you have booked. Pick fewer, or ask the owner.` } as const)
          : null;
    if (refused) {
      deps.openHolds.close(hold.holdId);
      return refused;
    }
  }

  try {
    // deltat rejects the hold outright if the span is already taken, which is the real
    // double-booking guard. One statement, so a group is held in full or not at all.
    await deps.dt.holds.placeMany([hold, ...hold.more].map((h) => ({ id: h.holdId, resourceId: h.calendarId, start, end, expiresAt })));
    if (!(await takenAway(deps, ids, hold))) return { ok: true, value: { holdId: hold.holdId, expiresAt } };
    await giveBack(deps, hold);
    return { ok: false, error: CHANGED_BY_OWNER };
  } catch (err) {
    await giveBack(deps, hold);
    return { ok: false, error: holdRefusalText(err, ids.length > 1) };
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

const MAX_EMAIL_LENGTH = 254;

/** An optional email as typed: blank is none; anything else must have the shape of one address. */
export function bookerEmail(raw: string | null | undefined): Outcome<string | null> {
  const value = raw?.trim() ?? "";
  if (value === "") return { ok: true, value: null };
  const at = value.indexOf("@");
  const domain = value.slice(at + 1);
  const shaped =
    value.length <= MAX_EMAIL_LENGTH &&
    at > 0 &&
    value.lastIndexOf("@") === at &&
    domain.includes(".") &&
    !domain.startsWith(".") &&
    !domain.endsWith(".") &&
    ![...value].some((c) => c.trim() === "" || c === "<" || c === ">");
  return shaped ? { ok: true, value } : { ok: false, error: "That email does not look right. Check it, or leave it empty." };
}

/** One answer for a hold that ran out, was never placed or is someone else's, so it reveals nothing. */
export const HOLD_GONE = { ok: false, error: "That hold is not open any more. Pick the time again." } as const;
/** deltat did not say whether it booked. */
export const MAYBE_BOOKED = "We could not confirm that booking, and it may have gone through. Ask the owner before you book again.";

/**
 * Everything that must be true before a hold may become a booking, for free or paid: the calendar
 * books directly, the hold is open and this caller's, and the name and email are usable.
 *
 * A hold placed by an account is booked by that account only. A visitor's hold has no account: its
 * id, 80 random bits handed only to the browser that placed it, is all there is to check.
 */
export function bookableHold(
  deps: HoldDeps,
  id: string,
  holdId: string,
  bookedBy: string,
  email: string | null,
  account: string | null
): Outcome<{ records: BookableRecord[]; hold: OpenHold; name: string; mail: string | null }> {
  const record = deps.registry.get(id);
  if (!record) return GONE;
  // A hold placed before the owner switched to requests must not become a booking either.
  if (record.bookingMode === "request") return { ok: false, error: REQUESTS_ONLY };
  if (record.floor) return { ok: false, error: PICK_FROM_PLAN };
  if (holdNeedsSignIn(record, account !== null)) return SIGN_IN_REQUIRED;

  const hold = deps.openHolds.get(holdId);
  if (!hold || hold.calendarId !== id) return HOLD_GONE;
  const records = [record, ...hold.more.flatMap((m) => deps.registry.get(m.calendarId) ?? [])];
  if (records.length !== hold.more.length + 1) return GONE;
  // The second half covers a visitor's hold from before the owner asked for sign-in or set a price.
  if (hold.account !== account && (hold.account !== null || records.some(needsAccount))) return HOLD_GONE;

  // Sanitized under the same rule as every other display string: the owner reads it.
  const name = ((): Outcome<string> => {
    try {
      return { ok: true, value: requireDisplayText(bookedBy, { field: "name", maxLength: MAX_BOOKER_NAME_LENGTH }) };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "That name will not work." };
    }
  })();
  if (!name.ok) return name;
  const mail = bookerEmail(email);
  if (!mail.ok) return mail;
  return { ok: true, value: { records, hold, name: name.value, mail: mail.value } };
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
 * booking-details, written after the kernel booking so a refused commit leaves no row. The messages to
 * them and to the owner are written down before it (guest-mail.ts); `mailed` says whether they get one.
 */
export async function commitHold(
  deps: HoldDeps & { payments: PaidCalendars; mail: GuestNotes },
  id: string,
  holdId: string,
  bookedBy: string,
  email: string | null,
  account: string | null
): Promise<Outcome<Booked>> {
  const checked = bookableHold(deps, id, holdId, bookedBy, email, account);
  if (!checked.ok) return checked;
  const { hold, name, mail, records } = checked.value;
  // Here, where every free booking passes, so no caller can leave the payment out.
  if (records.some((r) => deps.payments.takesPayment(r.id))) return { ok: false, error: "This time is paid by card. Pay for it to book it." };

  const { start, end, more } = hold;
  const label = opaqueRef();
  const calendarIds = records.map((r) => r.id);
  const about = aboutCalendars(deps.registry, calendarIds);
  const message = deps.mail.begin({
    ...{ kind: "booked", label, start, end, ...about },
    guest: mail === null ? null : { email: mail, account: hold.account, refunded: false },
    owner: tellOwner(deps.registry.ownerOf(id), { account: hold.account, name, email: mail }),
  });
  try {
    const outcome = await commitAndConfirm(deps.dt, { resourceId: id, holdId, start, end, label, more });
    if (outcome.kind === "unknown") {
      // deltat may still have the hold, so it keeps counting, and confirming again can still succeed.
      return { ok: false, error: MAYBE_BOOKED };
    }
    deps.openHolds.close(holdId);
    if (outcome.kind === "not_booked") return HOLD_GONE;
    const { bookingId } = outcome;
    // A failed write loses the person on the owner's side, never the booking they were told about.
    const byOwner = hold.account !== null && hold.account === about.calendarOwner;
    const guestUntold = !message.willSend && (byOwner || deps.mail.ownersOnly === true);
    const who = { account: hold.account, name, email: mail, note: null, source: "web", createdAt: Date.now(), guestUntold, holdId } as const;
    await deps.details.put(...[{ bookingId, calendarId: id }, ...more].map((b) => ({ bookingId: b.bookingId, calendarId: b.calendarId, ...who }))).catch(() => {});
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
