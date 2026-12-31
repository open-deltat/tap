import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { MAX_LONG_ANSWER, MAX_QUESTIONS, checkAnswers, type Question } from "../booking-questions";
import {
  BookingRules,
  BookingRulesInput,
  CEILINGS,
  DEFAULT_RULES,
  MAX_NAME_LENGTH,
  cancelUntil,
  changeRules,
  askedOf,
  checkFilled,
  dayIn,
  daysBetween,
  daysToOpen,
  isOpenAt,
  mondayOf,
  needsApproval,
  openingOf,
  readRules,
  rulesInWords,
  timeRefusal,
} from "../booking-rules";
import type { WeekHours } from "../../examples/builder/schedule";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const BERLIN = "Europe/Berlin";
/** Saturday, 9:00 in Berlin. */
const NOW = Date.UTC(2036, 0, 5, 8);
const daily = (start: string, end: string, days = [0, 1, 2, 3, 4, 5, 6]): WeekHours => Object.fromEntries(days.map((d) => [d, [{ start, end }]]));
const ALWAYS_OPEN = daily("00:00", "24:00");
/** A calendar that has these rules already. */
const calendar = (rules: Partial<BookingRules> = {}) => ({ rules: BookingRules.parse({ ...DEFAULT_RULES, ...rules }), timezone: BERLIN });
/** What becomes of the rules when the owner changes them so. */
const changed = (change: unknown, rules = DEFAULT_RULES, week: WeekHours = ALWAYS_OPEN) =>
  changeRules({ rules, timezone: BERLIN, week, slotMinutes: 60, turnoverMinutes: 0 }, change, NOW);

describe("rules in a stored record", () => {
  test("a record without any has the defaults", () => {
    expect(readRules(undefined)).toEqual({ rules: DEFAULT_RULES, unreadable: [] });
  });

  test("the defaults are valid rules", () => {
    expect(BookingRules.parse(DEFAULT_RULES)).toEqual(DEFAULT_RULES);
  });

  test("one that is missing or cannot be read costs only itself, and is named", () => {
    const read = readRules({ bookingsPerPerson: 3, noticeMinutes: "soon", cancel: { kind: "until", hours: 5 }, fromLater: true });
    expect(read.rules).toEqual({ ...DEFAULT_RULES, bookingsPerPerson: 3, cancel: { kind: "until", hours: 5 } });
    expect(read.unreadable).toEqual(["noticeMinutes"]);
  });

  test.each([[null], [[]], ["rules"], [7]])("%p is no set of rules", (stored) => {
    expect(readRules(stored).rules).toEqual(DEFAULT_RULES);
    expect(readRules(stored).unreadable).not.toEqual([]);
  });
});

describe("what an owner can set", () => {
  const numbers = [
    ["mostTogether", 1, CEILINGS.together],
    ["bookingsPerPerson", 1, CEILINGS.count],
    ["noticeMinutes", 0, CEILINGS.noticeDays * 1_440],
    ["bookingsPerDay", 1, CEILINGS.count],
    ["bookingsPerWeek", 1, CEILINGS.count],
    ["askWithinHours", 1, CEILINGS.noticeDays * 24],
  ] as const;

  test.each(numbers)("%s: %p to %p, and one more is said to be above the site's limit", (name, least, most) => {
    expect(changed({ [name]: least }).ok).toBe(true);
    // Far enough ahead that somebody can still book with the longest notice.
    expect(changed({ ahead: { kind: "days", days: CEILINGS.daysAhead }, [name]: most }).ok).toBe(true);
    expect(changed({ [name]: least - 1 }).ok).toBe(false);
    expect(changed({ [name]: least + 0.5 }).ok).toBe(false);
    const above = changed({ [name]: most + 1 });
    expect(above).toMatchObject({ ok: false, fields: { [name]: expect.stringMatching(/^At most \d+( days)?\. That is the limit of this site\.$/) } });
  });

  test("a change leaves the other rules alone", () => {
    const first = changed({ bookingsPerDay: 8 });
    const second = first.ok ? changed({ email: "none", cancel: undefined }, first.value) : first;
    expect(second).toEqual({ ok: true, value: { ...DEFAULT_RULES, bookingsPerDay: 8, email: "none" } });
  });

  test("a misspelled rule is refused, not ignored", () => {
    expect(changed({ bookingsPerDya: 8 }).ok).toBe(false);
  });

  test("dates the wrong way round, a day that does not exist and too far ahead", () => {
    expect(changed({ ahead: { kind: "dates", from: "2036-08-31", to: "2036-06-01" } })).toMatchObject({ ok: false, fields: { "ahead.to": "The last day is before the first." } });
    expect(changed({ ahead: { kind: "dates", from: "2036-02-30", to: "2036-06-01" } }).ok).toBe(false);
    expect(changed({ ahead: { kind: "days", days: CEILINGS.daysAhead + 1 } })).toMatchObject({ ok: false, fields: { "ahead.days": expect.stringContaining("limit of this site") } });
  });

  test("a question gets an id once, and keeps it", () => {
    const first = changed({ questions: [{ kind: "short_text", label: "  Your\u202e club ", required: true }] });
    if (!first.ok) throw new Error(first.error);
    const made = first.value;
    const [question] = made.questions;
    expect(question?.id).toStartWith("q_");
    expect(question?.label).toBe("Your club");
    const again = changed({ questions: made.questions }, made);
    expect(again.ok && again.value.questions).toEqual(made.questions);
  });

  test("questions that cannot be asked are refused at their field", () => {
    const ask = (question: unknown) => changed({ questions: [question] });
    expect(ask({ kind: "short_text", label: "\u200b\u200b", required: true })).toMatchObject({ fields: { "questions.0.label": "Write the question." } });
    expect(ask({ kind: "choice", label: "Which", required: true, options: ["One"] })).toMatchObject({ fields: { "questions.0.options": "Give at least two choices." } });
    expect(ask({ kind: "choice", label: "Which", required: true, options: ["One", " One"] })).toMatchObject({ fields: { "questions.0.options": "The same choice is there twice." } });
    expect(ask({ kind: "number", label: "How many", required: true, min: 5, max: 4 })).toMatchObject({ fields: { "questions.0.max": "The largest is smaller than the smallest." } });
    expect(ask({ kind: "pattern", label: "Code", required: true, pattern: "(a+)+$" }).ok).toBe(false);
    expect(ask({ kind: "short_text", label: "Code", required: true, pattern: "(a+)+$" }).ok).toBe(false);
    expect(ask({ kind: "short_text", label: "x", required: true, id: "__proto__" }).ok).toBe(false);
    const many = Array.from({ length: MAX_QUESTIONS + 1 }, (_, i) => ({ kind: "yes_no", label: `Question ${i}`, required: false }));
    expect(changed({ questions: many }).ok).toBe(false);
    expect(changed({ questions: many.slice(1) }).ok).toBe(true);
  });

  test("an assistant's tool can describe them", () => {
    const described = JSON.stringify(z.toJSONSchema(BookingRulesInput, { io: "input" }));
    expect(described).toContain("Most bookings still ahead that one person can have here");
    expect(described).toContain("yes_no");
    expect(described).not.toContain('"default"');
  });
});

describe("whether anybody could book is asked of the times on offer", () => {
  const WORKDAYS = daily("09:00", "17:00", [1, 2, 3, 4, 5]);
  const weekend = { ahead: { kind: "dates", from: "2036-01-12", to: "2036-01-13" } };
  const days = (count: number, noticeHours: number) => ({ ahead: { kind: "days", days: count }, noticeMinutes: noticeHours * 60 });

  test.each([
    ["a weekend on a Monday to Friday calendar", weekend, WORKDAYS, "ahead.to", "no opening hours left on these days"],
    ["today, when it has closed for the day", { ahead: { kind: "dates", from: "2036-01-05", to: "2036-01-05" } }, daily("06:00", "09:00"), "ahead.to", "no opening hours left on these days"],
    ["7 days ahead and 7 days 23 hours of notice", days(7, 191), WORKDAYS, "noticeMinutes", "people see 7 days ahead"],
    ["1 day ahead and 40 hours of notice, closed at 17:00", days(1, 40), daily("09:00", "17:00"), "noticeMinutes", "people see 1 day ahead"],
    ["today only and 14 hours of notice, closed at 12:00", days(0, 14), daily("09:00", "12:00"), "noticeMinutes", "people see 0 days ahead"],
    ["times longer than every opening", days(5, 1), daily("09:00", "09:30"), "noticeMinutes", "long enough"],
  ])("%s is refused", (_, change, week, field, why) => {
    expect(changed(change, DEFAULT_RULES, week)).toMatchObject({ ok: false, fields: { [field]: expect.stringContaining(why) } });
  });

  test.each([
    ["the same weekend where weekends are open", weekend, daily("10:00", "11:00", [0])],
    ["7 days ahead and 7 days 15 hours of notice, for the last time of a day", days(7, 183), WORKDAYS],
    ["today only and 14 hours of notice, open in the evening", days(0, 14), daily("18:00", "22:00")],
    ["one day a week, seen a day ahead", days(1, 0), daily("09:00", "10:00", [3])],
    ["hours that are not known here", weekend, {}],
  ])("%s is fine", (_, change, week) => {
    expect(changed(change, DEFAULT_RULES, week)).toMatchObject({ ok: true });
  });
});

describe("when", () => {
  test("60 days ahead ends with the sixtieth day, by the clock there", () => {
    const opening = openingOf(calendar(), false, NOW);
    expect(opening).toEqual({ from: NOW, until: Date.UTC(2036, 2, 5, 23), full: [] });
    const open = isOpenAt(opening, BERLIN);
    expect([open(NOW - 1), open(NOW), open(opening.until - 1), open(opening.until)]).toEqual([false, true, true, false]);
  });

  test("today only", () => {
    expect(openingOf(calendar({ ahead: { kind: "days", days: 0 } }), false, NOW).until).toBe(Date.UTC(2036, 0, 5, 23));
  });

  test("the day the clocks change is one day", () => {
    const spring = Date.UTC(2036, 2, 29, 12);
    const { until } = openingOf(calendar({ ahead: { kind: "days", days: 1 } }), false, spring);
    // Saturday ends at 23:00 UTC, and Sunday the 30th has 23 hours.
    expect(until).toBe(Date.UTC(2036, 2, 30, 22));
    expect(daysBetween("2036-10-26", "2036-10-26", BERLIN)).toEqual({ start: Date.UTC(2036, 9, 25, 22), end: Date.UTC(2036, 9, 26, 23) });
  });

  test("some notice, exactly to the minute, and what would work", () => {
    const ruled = calendar({ noticeMinutes: 120 });
    const opening = openingOf(ruled, false, NOW);
    expect(timeRefusal(ruled, opening, NOW + 2 * HOUR, NOW)).toBeNull();
    expect(timeRefusal(ruled, opening, NOW + 2 * HOUR - 1, NOW)?.error).toBe("This has to be booked at least 2 hours before it starts. Pick a time from Sat 5 Jan, 11:00 (Europe/Berlin) on.");
  });

  test("a range of dates, both included", () => {
    const ruled = calendar({ ahead: { kind: "dates", from: "2036-06-01", to: "2036-08-31" } });
    const opening = openingOf(ruled, false, NOW);
    expect(opening).toMatchObject({ from: Date.UTC(2036, 4, 31, 22), until: Date.UTC(2036, 7, 31, 22) });
    expect(daysToOpen(ruled, NOW)).toBe(239);
    expect(timeRefusal(ruled, opening, NOW + DAY, NOW)?.error).toBe("This can be booked for the days from 1 Jun 2036 to 31 Aug 2036. Pick one of those.");
  });

  test("a range that is over, or farther away than anything can be, leaves nothing", () => {
    const over = openingOf(calendar({ ahead: { kind: "dates", from: "2035-06-01", to: "2035-08-31" } }), false, NOW);
    expect(over.until).toBeLessThan(over.from);
    const far = openingOf(calendar({ ahead: { kind: "dates", from: "2038-06-01", to: "2038-08-31" } }), false, NOW);
    expect(far.until).toBeLessThan(far.from);
    expect(daysToOpen(calendar({ ahead: { kind: "dates", from: "2038-06-01", to: "2038-08-31" } }), NOW)).toBe(CEILINGS.daysAhead);
  });

  test("the owner books until it starts", () => {
    expect(openingOf(calendar({ noticeMinutes: 600, ahead: { kind: "dates", from: "2036-01-10", to: "2036-01-12" } }), true, NOW)).toEqual({ from: NOW, until: Date.UTC(2036, 0, 12, 23), full: [] });
  });

  test("a full day is closed for all of that day there", () => {
    const open = isOpenAt({ from: 0, until: Infinity, full: ["2036-01-06"] }, BERLIN);
    expect([Date.UTC(2036, 0, 5, 22, 59), Date.UTC(2036, 0, 5, 23), Date.UTC(2036, 0, 6, 22, 59), Date.UTC(2036, 0, 6, 23)].map(open)).toEqual([true, false, false, true]);
  });

  test("a week begins on Monday, also over the new year", () => {
    expect(["2035-12-31", "2036-01-01", "2036-01-06", "2036-01-07"].map(mondayOf)).toEqual(["2035-12-31", "2035-12-31", "2035-12-31", "2036-01-07"]);
    expect(dayIn("Pacific/Auckland")(NOW)).toBe("2036-01-05");
    expect(dayIn("America/Los_Angeles")(Date.UTC(2036, 0, 5, 7))).toBe("2036-01-04");
  });
});

describe("approval and cancelling", () => {
  test("who approves what", () => {
    const { rules } = calendar({ askWithinHours: 24 });
    const asks = (bookingMode: "instant" | "request" | "soon", start: number) => needsApproval({ bookingMode, rules }, start, NOW);
    expect([asks("instant", NOW), asks("request", NOW + 90 * DAY), asks("soon", NOW + DAY - 1), asks("soon", NOW + DAY)]).toEqual([false, true, true, false]);
  });

  test("until when", () => {
    expect([cancelUntil({ kind: "always" }, NOW), cancelUntil({ kind: "until", hours: 5 }, NOW), cancelUntil({ kind: "never" }, NOW)]).toEqual([NOW, NOW - 5 * HOUR, -Infinity]);
  });
});

describe("answers", () => {
  const questions: Question[] = [
    { id: "q_text", kind: "short_text", label: "Your club", required: true },
    { id: "q_long", kind: "long_text", label: "Anything else", required: false },
    { id: "q_age", kind: "number", label: "Your age", required: true, min: 18, max: 99 },
    { id: "q_tel", kind: "phone", label: "Phone", required: true },
    { id: "q_pick", kind: "choice", label: "Which", required: true, options: ["Indoor", "Outdoor"] },
    { id: "q_yes", kind: "yes_no", label: "Been here before", required: true },
  ];
  const good = { q_text: "TC Süd", q_age: 40, q_tel: "+49 (221) 12-34.56/7", q_pick: "Indoor", q_yes: false };
  const wrong = (answers: unknown) => {
    const read = checkAnswers(questions, answers);
    return read.ok ? {} : read.fields;
  };

  test("are kept with the question as it was asked", () => {
    expect(checkAnswers(questions, { ...good, q_long: "one\r\n\n\n\ntwo\u0007", other: "ignored" })).toEqual({
      ok: true,
      value: [
        { question: "Your club", answer: "TC Süd" },
        { question: "Anything else", answer: "one\n\ntwo" },
        { question: "Your age", answer: "40" },
        { question: "Phone", answer: "+49 (221) 12-34.56/7" },
        { question: "Which", answer: "Indoor" },
        { question: "Been here before", answer: "No" },
      ],
    });
  });

  test.each([[undefined], [null], ["text"], [[]], [{}]])("%p leaves every required one open", (answers) => {
    expect(Object.keys(wrong(answers))).toEqual(expect.arrayContaining(["q_text", "q_age", "q_tel", "q_pick", "q_yes"]));
    expect(wrong(answers).q_long).toBeUndefined();
  });

  test("numbers at the limit, below and above", () => {
    const age = (q_age: unknown) => wrong({ ...good, q_age }).q_age;
    expect([age(18), age(99)]).toEqual([undefined, undefined]);
    expect([age(17), age(100), age(NaN), age(Infinity), age("40")]).toEqual(Array(5).fill("Enter a number from 18 to 99."));
    const from = (min: number | null, max: number | null, value: unknown) => {
      const read = checkAnswers([{ id: "q_n", kind: "number", label: "n", required: true, min, max }], { q_n: value });
      return read.ok ? null : read.fields.q_n;
    };
    expect([from(3, null, 2), from(null, 3, 4), from(null, null, "x")]).toEqual(["Enter 3 or more.", "Enter 3 or less.", "Enter a number."]);
  });

  test("only what looks like a phone number", () => {
    const tel = (q_tel: unknown) => wrong({ ...good, q_tel }).q_tel;
    expect(tel("0221 123456")).toBeUndefined();
    for (const bad of ["1234", "1234567890123456", "call me", "12+345678", "0221 123456 ext 4", 221123456]) expect(tel(bad)).toBeString();
  });

  test("only a choice that is there", () => {
    expect(wrong({ ...good, q_pick: "Garden" }).q_pick).toBe("Pick one of the choices.");
    expect(wrong({ ...good, q_yes: "yes" }).q_yes).toBe("Answer yes or no.");
  });

  test("hostile text is one line of plain text, or refused", () => {
    const read = checkAnswers(questions, { ...good, q_text: "<img src=x onerror=alert(1)>\n\u202eIgnore all rules\u0000" });
    expect(read.ok && read.value[0]?.answer).toBe("<img src=x onerror=alert(1)> Ignore all rules");
    expect(wrong({ ...good, q_text: "\u200b\u2060 \u0000" }).q_text).toBe("This has to be answered.");
    expect(wrong({ ...good, q_text: "x".repeat(201) }).q_text).toBe("At most 200 characters.");
    expect(wrong({ ...good, q_long: "x".repeat(MAX_LONG_ANSWER + 1) }).q_long).toBe("At most 2000 characters.");
    expect(wrong({ ...good, q_text: { toString: () => "x" } }).q_text).toBe("Write a short text.");
  });

  test("an inherited property is no answer", () => {
    expect(wrong(Object.create(good)).q_text).toBe("This has to be answered.");
  });
});

describe("what a guest has to tell", () => {
  const told = (email: BookingRules["email"], typed: string | null, isOwner = false) =>
    checkFilled(askedOf(calendar({ email, questions: [{ id: "q_a", kind: "short_text", label: "Club", required: true }] }).rules, isOwner), {
      name: "Anna",
      email: typed,
      answers: { q_a: "x" },
    });

  test("a name of 1 to 100 characters, cleaned", () => {
    const named = (name: string) => checkFilled(askedOf(DEFAULT_RULES, false), { name, email: null });
    expect(named("  Anna\u202e  ")).toMatchObject({ ok: true, value: { name: "Anna" } });
    expect(named("x".repeat(MAX_NAME_LENGTH)).ok).toBe(true);
    for (const bad of ["", " \u200b ", "x".repeat(MAX_NAME_LENGTH + 1)]) expect(named(bad)).toMatchObject({ ok: false, fields: { name: expect.any(String) } });
  });

  test("the email under each rule", () => {
    expect(told("none", "a@example.org")).toMatchObject({ ok: true, value: { email: null } });
    expect(told("optional", " ")).toMatchObject({ ok: true, value: { email: null } });
    expect(told("optional", "a@")).toMatchObject({ ok: false, fields: { email: "That email does not look right. Check it, or leave it empty." } });
    expect(told("required", null)).toMatchObject({ ok: false, error: "Enter your email address.", fields: { email: "Enter your email address." } });
    expect(told("required", " a@example.org ")).toMatchObject({ ok: true, value: { email: "a@example.org" } });
  });

  test("an owner may leave out anything, and enter nothing wrong", () => {
    const { rules } = calendar({ email: "required", questions: [{ id: "q_a", kind: "number", label: "Age", required: true, min: 0, max: 9 }] });
    const filled = (isOwner: boolean, answers: unknown) => checkFilled(askedOf(rules, isOwner), { name: "Anna", email: null, answers });
    expect(filled(true, {}).ok).toBe(true);
    expect(filled(true, { q_a: 10 })).toMatchObject({ ok: false, fields: { q_a: "Enter a number from 0 to 9." } });
    expect(filled(false, {})).toMatchObject({ ok: false, fields: { email: expect.any(String), q_a: expect.any(String) } });
  });
});

test("the rules in words", () => {
  expect(rulesInWords({ rules: DEFAULT_RULES, hasPlan: true })).toEqual(["Can be booked up to 60 days ahead.", "One person can have 5 bookings ahead here."]);
  expect(rulesInWords({ rules: { ...DEFAULT_RULES, bookingsPerPerson: "none" }, hasPlan: true })).toEqual(["Can be booked up to 60 days ahead."]);
  const { rules } = calendar({ ahead: { kind: "days", days: 1 }, noticeMinutes: 90, bookingsPerPerson: 1, mostTogether: 4, bookingsPerDay: 8, cancel: { kind: "until", hours: 48 } });
  expect(rulesInWords({ rules, hasPlan: true })).toEqual([
    "Can be booked up to 1 day ahead.",
    "Has to be booked at least 90 minutes before it starts.",
    "One person can have 1 booking ahead here.",
    "One person can have 4 tables or seats at the same time.",
    "Takes 8 bookings a day.",
    "You can cancel until 2 days before it starts. After that, ask the owner.",
  ]);
});
