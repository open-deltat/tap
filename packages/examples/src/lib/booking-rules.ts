import { expandRecurrence } from "@open-deltat/client/recurrence";
import { z } from "zod";
import { dateRangeInZone, type WeekHours } from "../examples/builder/schedule";
import { checkAnswers, fieldErrors, Questions, QuestionsInput, withIds, type Answer, type FieldErrors } from "./booking-questions";
import { dayAndTime, describeInstant } from "./describe-time";
import { collapseDisplayText } from "./display-text";
import { keepsHours, offeredTimes, type Timetable } from "./offered-times";
import { perZone } from "./per-zone";
import { LIMITS, NO_LIMIT } from "./site-limits";
import type { Slot } from "./slots";

// The rules an owner sets for booking on one calendar: how many, how far ahead, until when it can be
// cancelled, and what a guest has to tell. One schema: the owner's form, their assistant's tools and
// the server check with it, and every type comes from it.
//
// This module decides from what it is told. Counting what is held and booked is booking-limits.ts.
// Pure and without server imports, so the browser can ask too.

/**
 * What no owner can go above, because it protects the site and not one calendar. Every other number is
 * the calendar's own.
 */
export const CEILINGS = {
  holdsPerAccount: LIMITS.openHolds,
  together: LIMITS.together,
  daysAhead: LIMITS.daysAhead,
  noticeDays: LIMITS.noticeDays,
  count: LIMITS.ruleCount,
} as const;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

const whole = (min: number, max: number, unit: string) =>
  z
    .number(`Enter a whole number${unit && ` of ${unit}`}.`)
    .int("Enter a whole number.")
    .min(min, `At least ${min}.`)
    .max(max, `At most ${max}. That is the limit of this site.`);

/** Outside these years days cannot be worked out (daysBetween), and nobody means one. */
const Day = z.iso.date("Pick a day.").refine((day) => day >= "2000-01-01" && day <= "2999-12-31", "Check the year.");

const RULES = {
  mostTogether: whole(1, CEILINGS.together, "")
    .nullable()
    .describe(`Most tables or seats one person can have at the same time, so also in one booking, 1 to ${CEILINGS.together}. null: a quarter of the plan, at least 2 and at most ${CEILINGS.together}. Only for a calendar with a floor plan`),
  bookingsPerPerson: z
    .union([whole(1, CEILINGS.count, "bookings"), z.literal("none")], "Enter a whole number of bookings.")
    .nullable()
    .describe(`Most bookings still ahead that one person can have here. null: ${LIMITS.bookingsPerPerson}, for everybody who is signed in. A number of your own makes people sign in, so that everybody is counted. "none": no limit here`),
  ahead: z
    .discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("days"), days: whole(0, CEILINGS.daysAhead, "days").describe("0 is today only") }),
      z.strictObject({ kind: z.literal("dates"), from: Day, to: Day }),
    ])
    .refine((a) => a.kind === "days" || a.from <= a.to, { path: ["to"], error: "The last day is before the first." })
    .describe(`How far ahead people see and book: {kind: "days", days} from today on, or {kind: "dates", from, to} for the days between two dates (YYYY-MM-DD, both included), never more than ${CEILINGS.daysAhead} days ahead`),
  noticeMinutes: z
    .number("Enter a number, or 0.")
    .int("Enter a time in whole minutes.")
    .min(0, "Enter 0 or more.")
    .max(CEILINGS.noticeDays * 1_440, `At most ${CEILINGS.noticeDays} days. That is the limit of this site.`)
    .describe("How long before the start booking ends, in minutes. 0: until it starts"),
  bookingsPerDay: whole(1, CEILINGS.count, "bookings").nullable().describe("Most bookings the calendar takes on one day, or null for no limit. Tables booked together are one"),
  bookingsPerWeek: whole(1, CEILINGS.count, "bookings").nullable().describe("The same for a week from Monday to Sunday"),
  askWithinHours: whole(1, CEILINGS.noticeDays * 24, "hours").describe('Only where takes_meeting_requests is "when_soon": the owner approves what starts within so many hours, and everything later books at once'),
  cancel: z
    .discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("always") }),
      z.strictObject({ kind: z.literal("until"), hours: whole(1, CEILINGS.noticeDays * 24, "hours") }),
      z.strictObject({ kind: z.literal("never") }),
    ])
    .describe('Until when guests can cancel by themselves: {kind: "always"} until it starts, {kind: "until", hours} before the start, or {kind: "never"}, and they ask the owner. A booking keeps the rule it was made under. The owner can always cancel'),
  email: z.enum(["none", "optional", "required"]).describe("Whether people are asked for an email address. A typed address is not checked: only that of somebody who signed in is known to be theirs"),
} as const;

const QUESTIONS = "What everybody who books is asked, in this order. Replaces all questions there are";

/** All rules of a calendar, as stored. */
export const BookingRules = z.strictObject({ ...RULES, questions: Questions.describe(QUESTIONS) });
export type BookingRules = Readonly<z.infer<typeof BookingRules>>;

/** What an owner changes, in their form or through their assistant. What is left out stays as it is. */
export const BookingRulesInput = z.strictObject({ ...RULES, questions: QuestionsInput.describe(QUESTIONS) }).partial();
export type BookingRulesInput = z.infer<typeof BookingRulesInput>;

export type CancelRule = BookingRules["cancel"];
export const StoredCancelRule = RULES.cancel;

export const DEFAULT_DAYS_AHEAD = 60;

/** As booking works where the owner chose nothing. null for a person's bookings is the site's number (personLimit). */
export const DEFAULT_RULES: BookingRules = {
  mostTogether: null,
  bookingsPerPerson: null,
  ahead: { kind: "days", days: DEFAULT_DAYS_AHEAD },
  noticeMinutes: 0,
  bookingsPerDay: null,
  bookingsPerWeek: null,
  askWithinHours: 24,
  cancel: { kind: "always" },
  email: "optional",
  questions: [],
};

/**
 * The rules in a stored record. One that is missing is the default. So is one that cannot be read, for
 * its owner to look at: `unreadable` names it, and nobody else books until they did (Ruled.rulesUnread).
 */
export function readRules(stored: unknown): { rules: BookingRules; unreadable: string[] } {
  if (stored === undefined) return { rules: DEFAULT_RULES, unreadable: [] };
  const given = new Map(typeof stored === "object" && stored !== null ? Object.entries(stored) : []);
  const known = Object.entries(BookingRules.shape).filter(([name]) => given.has(name));
  const bad = known.filter(([name, schema]) => !schema.safeParse(given.get(name)).success).map(([name]) => name);
  const good = Object.fromEntries(known.filter(([name]) => !bad.includes(name)).map(([name]) => [name, given.get(name)]));
  return { rules: BookingRules.parse({ ...DEFAULT_RULES, ...good }), unreadable: given.size === 0 ? ["all of them"] : bad };
}

/**
 * The rules of `calendar` after an owner's change, or what is wrong with it, by field ("ahead.days",
 * "questions.0.label"). Days and notice are looked at only when they change: dates that have run out
 * since must not stand in the way of another rule.
 */
export function changeRules(calendar: Offering, change: unknown, now: number): { ok: true; value: BookingRules } | { ok: false; error: string; fields: FieldErrors } {
  const { rules } = calendar;
  const refused = (fields: FieldErrors) => {
    const [first] = Object.entries(fields);
    return { ok: false, error: first ? `${first[0]}: ${first[1]}` : "These rules cannot be read.", fields } as const;
  };
  const read = BookingRulesInput.safeParse(change);
  if (!read.success) return refused(fieldErrors(read.error));
  const { questions } = read.data;
  // A server action can carry a rule whose value is undefined. That is a rule left out, not one taken away.
  const given = Object.fromEntries(Object.entries(read.data).filter(([, rule]) => rule !== undefined));
  const value = BookingRules.parse({ ...rules, ...given, ...(questions && { questions: withIds(questions, rules.questions) }) });
  const when = (r: BookingRules) => JSON.stringify([r.ahead, r.noticeMinutes]);
  // These can be read, whatever was wrong with the ones they replace.
  const wrong = when(value) === when(rules) ? {} : wrongDays({ ...calendar, rules: value, rulesUnread: false }, now);
  return Object.keys(wrong).length > 0 ? refused(wrong) : { ok: true, value };
}

/** Days that can be read and still make no sense: a year nobody meant, or nothing left to book. */
function wrongDays(calendar: Offering, now: number): FieldErrors {
  const { rules, timezone } = calendar;
  const { ahead } = rules;
  if (ahead.kind === "dates") {
    const today = dateRangeInZone(now, timezone, 0).fromDate;
    const last = plusDays(today, CEILINGS.daysAhead);
    const tooFar = `This is more than ${CEILINGS.daysAhead} days ahead, the most on this site. Check the year.`;
    const wrong = {
      ...(ahead.from < plusDays(today, -365) && { "ahead.from": "This is more than a year ago. Check the year." }),
      ...(ahead.from > last && { "ahead.from": tooFar }),
      ...(ahead.to > last && { "ahead.to": tooFar }),
    };
    if (Object.keys(wrong).length > 0) return wrong;
  }
  const never = neverBookable(calendar, now);
  return never ? { [never.field]: never.why } : {};
}

/** A calendar with all that decides which times it offers. */
export interface Offering extends Ruled, Timetable {
  /** Between two bookings. Kept in deltat, so it is not in the calendar's record. */
  readonly turnoverMinutes: number;
}

const AROUND_THE_CLOCK: WeekHours = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((dow) => [dow, [{ start: "00:00", end: "24:00" }]]));

/**
 * The last time offered on each day of the last week that people see. If nobody can book one of these,
 * nobody can book any: an earlier one leaves less notice. For days counted from today it is the week
 * after the last one seen now, so that every weekday is looked at on the first day it is seen.
 */
function lastTimes(calendar: Offering, now: number): number[] {
  const { rules: { ahead }, timezone, week } = calendar;
  const toDay = ahead.kind === "dates" ? ahead.to : plusDays(dateRangeInZone(now, timezone, 0).fromDate, ahead.days + 7);
  const weekBefore = plusDays(toDay, -7);
  const fromDay = ahead.kind === "dates" && ahead.from > weekBefore ? ahead.from : weekBefore;
  // Calendars from before the hours were kept have theirs only in deltat, so nothing is said about them.
  const times = offeredTimes({ ...calendar, week: keepsHours(calendar) ? week : AROUND_THE_CLOCK, fromDay, toDay });
  const day = dayIn(timezone);
  return [...new Map(times.map(({ start }) => [day(start), start])).values()];
}

/**
 * Why nobody can book this calendar, now or on a later day, and the rule to change. Null as long as one
 * time is left that somebody can. It is asked of the times that are offered and of the opening that
 * every hold is checked against, so it cannot say anything else than they do. What is booked or closed
 * for once is not looked at.
 */
export function neverBookable(calendar: Offering, now: number): { readonly field: "ahead.to" | "noticeMinutes"; readonly why: string } | null {
  const { rules: { ahead, noticeMinutes }, timezone } = calendar;
  const times = lastTimes(calendar, now);
  const day = dayIn(timezone);
  const canBeBooked = (start: number): boolean => {
    // A minute after the midnight it comes into view: a time open only at that very moment is open to nobody.
    const firstSeen = ahead.kind === "dates" ? now : Math.max(now, daysBetween(plusDays(day(start), -ahead.days), day(start), timezone).start + 60_000);
    return isOpenAt(openingOf(calendar, false, firstSeen), timezone)(start);
  };
  if (times.some(canBeBooked)) return null;
  if (ahead.kind === "days") {
    if (times.length === 0) return { field: "noticeMinutes", why: "Nobody could book: no opening of this calendar is long enough for one time. Change the hours, or how long one time is." };
    return { field: "noticeMinutes", why: `Nobody could book: people see ${plural(ahead.days, "day")} ahead, and this asks for ${inDaysAndHours(noticeMinutes)}. Enter less, or let them book further ahead.` };
  }
  if (daysBetween(ahead.from, ahead.to, timezone).end <= now) return { field: "ahead.to", why: "The days people can book are over, so nobody can book. Pick a later last day." };
  if (!times.some((start) => start >= now)) return { field: "ahead.to", why: "Nobody could book: this calendar has no opening hours left on these days. Pick other days, or change the hours." };
  return { field: "noticeMinutes", why: `Nobody could book: with ${inDaysAndHours(noticeMinutes)} of notice, ${dateInWords(ahead.to)} is too soon already. Enter less, or pick a later last day.` };
}

/** The same for the owner to read, and also when it is because of a rule that cannot be read. */
export const whyNobodyCanBook = (calendar: Offering, now: number): string | null =>
  calendar.rulesUnread
    ? "Some of these rules could not be read and are shown here as they are on a new calendar. Nobody can book until you have checked all of them and saved them again."
    : (neverBookable(calendar, now)?.why ?? null);

/** Why somebody may not do this, and what would work. */
export interface Refusal {
  readonly ok: false;
  readonly error: string;
  /** What is wrong with what they filled in, by "name", "email" or a question's id. */
  readonly fields?: FieldErrors;
  /** With `fields`: what is asked now. The owner may have changed it since whoever books last looked. */
  readonly asked?: Asked;
  /** The time they held cannot be booked any more, so they have to pick again. */
  readonly isLost?: true;
  /** Somebody else was quicker, or the owner is at it: what they picked is not free. Another one may be. */
  readonly isTaken?: true;
}

/** What somebody has to fill in, beside their name. */
export type Asked = Pick<BookingRules, "email" | "questions">;

/** What the rules need to know about a calendar. */
export interface Ruled {
  readonly rules: BookingRules;
  readonly timezone: string;
  /** A stored rule could not be read. It may have been a limit, so only the owner books until they have saved the rules again. */
  readonly rulesUnread?: boolean;
}

export const RULES_UNREAD = { ok: false, error: "Nobody can book here right now: this calendar's rules could not be read, and its owner has to look at them first." } as const;

/**
 * Whether holds and bookings here belong to an account: the owner asked for sign-in, the time costs
 * money, or they chose how many each person can have. Something a person pays for has to be theirs, and
 * without an account nobody can be counted, so neither needs a second switch. The site's own number
 * does not ask for one: it would close every calendar whose owner lets people book without.
 */
export function needsAccount(calendar: { readonly requireLoginToBook: boolean; readonly priceCents: number | null; readonly rules: Pick<BookingRules, "bookingsPerPerson"> }): boolean {
  return calendar.requireLoginToBook || (calendar.priceCents ?? 0) > 0 || typeof calendar.rules.bookingsPerPerson === "number";
}

/** How many bookings one person can have ahead on a calendar, or null for any number. */
export function personLimit({ bookingsPerPerson }: Pick<BookingRules, "bookingsPerPerson">): number | null {
  const most = bookingsPerPerson ?? LIMITS.bookingsPerPerson;
  return most === "none" || most >= NO_LIMIT ? null : most;
}

// Days ---------------------------------------------------------------------------------------------

export const plusDays = (day: string, days: number): string => new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);

const dateFormat = perZone("en-US", { year: "numeric", month: "2-digit", day: "2-digit" });

/** The date (YYYY-MM-DD) of an instant by the clock in `timeZone`. */
export function dayIn(timeZone: string): (ms: number) => string {
  const format = dateFormat(timeZone);
  return (ms) => {
    const parts = format.formatToParts(ms);
    const part = (type: "year" | "month" | "day") => parts.find((p) => p.type === type)?.value ?? "";
    return `${part("year")}-${part("month")}-${part("day")}`;
  };
}

/** The Monday of a date's week. */
export const mondayOf = (day: string): string => plusDays(day, -((new Date(Date.parse(day)).getUTCDay() + 6) % 7));

/** From midnight to midnight by the clock there, whatever the clocks do in between. */
export function daysBetween(first: string, last: string, timeZone: string): Slot {
  const [from, to] = [first, last].map((day) => expandRecurrence({ daysOfWeek: [0, 1, 2, 3, 4, 5, 6], startTime: "00:00", endTime: "24:00", fromDate: day, toDate: day, timeZone })[0]);
  if (!from || !to) throw new Error(`There is no day from ${first} to ${last}.`);
  return { start: from.start, end: to.end };
}

/** How many days from today the open hours have to reach. */
export function daysToOpen({ rules: { ahead }, timezone }: Ruled, now: number): number {
  if (ahead.kind === "days") return ahead.days;
  const today = dateRangeInZone(now, timezone, 0).fromDate;
  return Math.min(CEILINGS.daysAhead, Math.max(0, (Date.parse(ahead.to) - Date.parse(today)) / DAY_MS));
}

// When ---------------------------------------------------------------------------------------------

/** When a time has to begin to be booked now. */
export interface Opening {
  readonly from: number;
  /** Not included. */
  readonly until: number;
  /** Dates on which the calendar takes no more bookings. */
  readonly full: readonly string[];
}

/** Without `full`, which has to be counted. The owner books until a time starts, as far as their hours reach. */
export function openingOf(calendar: Ruled, isOwner: boolean, now: number): Opening {
  const { rules, timezone } = calendar;
  const today = dateRangeInZone(now, timezone, 0).fromDate;
  const until = daysBetween(today, plusDays(today, daysToOpen(calendar, now)), timezone).end;
  if (isOwner) return { from: now, until, full: [] };
  if (calendar.rulesUnread) return { from: now, until: now, full: [] };
  const notice = now + rules.noticeMinutes * 60_000;
  const { ahead } = rules;
  if (ahead.kind === "days") return { from: notice, until, full: [] };
  // Dates that are over leave nothing: `until` is then today's end, which the first line below cuts off.
  const dates = daysBetween(ahead.from, ahead.to, timezone);
  return { from: Math.max(notice, dates.start), until: Math.min(until, dates.end), full: [] };
}

export function isOpenAt({ from, until, full }: Opening, timeZone: string): (start: number) => boolean {
  const day = dayIn(timeZone);
  return (start) => start >= from && start < until && (full.length === 0 || !full.includes(day(start)));
}

const inDaysAndHours = (minutes: number): string => {
  const units = [
    [minutes / 1_440, "day"],
    [minutes / 60, "hour"],
    [minutes, "minute"],
  ] as const;
  const [count, unit] = units.find(([n]) => Number.isInteger(n) && n > 0) ?? units[2];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
};

export const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

/** "5 Jan 2027", of a date that is no instant. */
const dateInWords = (day: string): string => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(Date.parse(day));

/** Why `start` is too soon or too far for this calendar, or null. */
export function timeRefusal(calendar: Ruled, opening: Opening, start: number, now: number): Refusal | null {
  const { rules, timezone } = calendar;
  const { ahead, noticeMinutes } = rules;
  if (calendar.rulesUnread && opening.until <= now) return RULES_UNREAD;
  if (start >= now && start < opening.from && noticeMinutes > 0 && start < now + noticeMinutes * 60_000) {
    return { ok: false, error: `This has to be booked at least ${inDaysAndHours(noticeMinutes)} before it starts. Pick a time from ${describeInstant(now + noticeMinutes * 60_000, timezone)} on.` };
  }
  if (start >= now && (start < opening.from || start >= opening.until)) {
    return {
      ok: false,
      error:
        ahead.kind === "dates"
          ? `This can be booked for the days from ${dateInWords(ahead.from)} to ${dateInWords(ahead.to)}. Pick one of those.`
          : `This can be booked up to ${plural(ahead.days, "day")} ahead. Pick a day until ${dayAndTime(opening.until - 1, timezone).day}.`,
    };
  }
  return null;
}

// Approval -----------------------------------------------------------------------------------------

/**
 * `instant`: a time is held and booked at once. `request`: people ask for a time and the owner approves
 * each (meeting-requests.ts), so nothing is held until then. `soon`: the owner approves only what starts
 * within `askWithinHours`, and everything later is booked at once.
 */
export const BOOKING_MODES = ["instant", "request", "soon"] as const;
export type BookingMode = (typeof BOOKING_MODES)[number];
export const isBookingMode = (value: unknown): value is BookingMode => BOOKING_MODES.some((mode) => mode === value);

/** From when on a time books at once. Before that, the owner approves it. */
export function booksAtOnceFrom({ bookingMode, rules }: { readonly bookingMode: BookingMode; readonly rules: BookingRules }, now: number): number {
  switch (bookingMode) {
    case "instant":
      return -Infinity;
    case "request":
      return Infinity;
    case "soon":
      return now + rules.askWithinHours * HOUR_MS;
  }
}

/** Whether the owner approves a time that starts then, for somebody who asks at `now`. */
export const needsApproval = (calendar: Parameters<typeof booksAtOnceFrom>[0], start: number, now: number): boolean => start < booksAtOnceFrom(calendar, now);

// Cancelling ---------------------------------------------------------------------------------------

/** Until when a guest can cancel a booking that starts then. Not included. */
export function cancelUntil(rule: CancelRule, start: number): number {
  switch (rule.kind) {
    case "always":
      return start;
    case "until":
      return start - rule.hours * HOUR_MS;
    case "never":
      return -Infinity;
  }
}

/** The rule as whoever books reads it before they do. `paid`: by card, so cancelling brings it back. */
export function cancelInWords(rule: CancelRule, paid = false): string {
  switch (rule.kind) {
    case "always":
      return paid ? "Cancel before it starts and you get everything back." : "You can cancel until it starts.";
    case "until": {
      const before = `${inDaysAndHours(rule.hours * 60)} before it starts`;
      return `${paid ? `Cancel up to ${before} and you get everything back` : `You can cancel until ${before}`}. After that, ask the owner.`;
    }
    case "never":
      return "You cannot cancel this yourself. Ask the owner if you need to.";
  }
}

// What is asked --------------------------------------------------------------------------------------

const MAX_EMAIL_LENGTH = 254;

const hasEmailShape = (value: string): boolean => {
  const at = value.indexOf("@");
  const domain = value.slice(at + 1);
  return (
    value.length <= MAX_EMAIL_LENGTH &&
    at > 0 &&
    value.lastIndexOf("@") === at &&
    domain.includes(".") &&
    !domain.startsWith(".") &&
    !domain.endsWith(".") &&
    ![...value].some((c) => c.trim() === "" || c === "<" || c === ">")
  );
};

/** The email as typed, under the calendar's rule: null when there is none or none is asked for. */
export const emailSchema = (rule: BookingRules["email"]) =>
  z
    .string()
    .nullish()
    .transform((raw, ctx): string | null => {
      const value = raw?.trim() ?? "";
      // Not asked for is not kept either, whoever sends one.
      if (rule === "none") return null;
      if (value === "") {
        if (rule === "required") ctx.addIssue("Enter your email address.");
        return null;
      }
      if (!hasEmailShape(value)) ctx.addIssue(`That email does not look right. Check it${rule === "optional" ? ", or leave it empty" : ""}.`);
      return value;
    });

export const MAX_NAME_LENGTH = 60;
/** The owner reads it, so it is cleaned like every other text from a stranger (display-text.ts). */
export const nameSchema = z.string("A name is required.").overwrite(collapseDisplayText).min(1, "A name is required.").max(MAX_NAME_LENGTH, `A name can be at most ${MAX_NAME_LENGTH} characters.`);

/** What whoever books filled in, as it arrives: from a form, an assistant, or somebody trying things. */
export interface Filled {
  readonly name: string;
  readonly email?: string | null;
  /** By the question's id. */
  readonly answers?: unknown;
}

/** The same, checked. */
export interface Told {
  readonly name: string;
  readonly email: string | null;
  readonly answers: readonly Answer[];
}

/** What this person has to fill in. An owner who enters somebody leaves out what they do not know. */
export const askedOf = ({ email, questions }: Asked, isOwner: boolean): Asked =>
  isOwner ? { email: email === "required" ? "optional" : email, questions: questions.map((q) => ({ ...q, required: false })) } : { email, questions };

/** Whether that is all that is asked. All of it is checked at once, so that whoever books sees everything that is missing. */
export function checkFilled(asked: Asked, filled: Filled): { ok: true; value: Told } | (Refusal & { readonly fields: FieldErrors }) {
  const [name, email, answers] = [nameSchema.safeParse(filled.name), emailSchema(asked.email).safeParse(filled.email), checkAnswers(asked.questions, filled.answers)];
  if (name.success && email.success && answers.ok) return { ok: true, value: { name: name.data, email: email.data, answers: answers.value } };
  const own = {
    ...(!name.success && { name: name.error.issues[0]?.message ?? "A name is required." }),
    ...(!email.success && { email: email.error.issues[0]?.message ?? "Check the email address." }),
  };
  const fields = { ...own, ...(!answers.ok && answers.fields) };
  // A question is the owner's own words, so the sentence does not repeat it.
  const [only, ...more] = answers.ok ? Object.values(own) : [];
  return { ok: false, error: only !== undefined && more.length === 0 ? only : "Something is missing or not right. Look at each field.", fields, asked };
}

/** The rules that somebody who books should know, in plain sentences. Nothing for what is as usual. */
export function rulesInWords({ rules, hasPlan, isList = false }: { readonly rules: BookingRules; readonly hasPlan: boolean; readonly isList?: boolean }): string[] {
  const [one, several] = isList ? ["person or room", "people or rooms"] : ["table or seat", "tables or seats"];
  const { ahead, noticeMinutes, bookingsPerDay, bookingsPerWeek, mostTogether, cancel } = rules;
  const perPerson = personLimit(rules);
  return [
    ahead.kind === "dates" ? `Open for the days from ${dateInWords(ahead.from)} to ${dateInWords(ahead.to)}.` : `Can be booked up to ${plural(ahead.days, "day")} ahead.`,
    ...(noticeMinutes > 0 ? [`Has to be booked at least ${inDaysAndHours(noticeMinutes)} before it starts.`] : []),
    ...(perPerson !== null ? [`One person can have ${plural(perPerson, "booking")} ahead here.`] : []),
    ...(hasPlan && mostTogether !== null ? [`One person can have ${plural(mostTogether, one, several)} at the same time.`] : []),
    ...(bookingsPerDay !== null ? [`Takes ${plural(bookingsPerDay, "booking")} a day.`] : []),
    ...(bookingsPerWeek !== null ? [`Takes ${plural(bookingsPerWeek, "booking")} a week.`] : []),
    ...(cancel.kind !== "always" ? [cancelInWords(cancel)] : []),
  ];
}
