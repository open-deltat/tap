import { describe, expect, test } from "bun:test";
import { DEFAULT_RULES, changeRules, type BookingRules } from "@open-deltat/examples/lib/booking-rules";
import { changeOf, draftOf, newQuestion, type RulesDraft } from "./rules-draft";

// What the owner's form shows and what it sends. The form is right when saving it untouched changes
// nothing, whatever the rules are, and when the schema's refusals land on the fields it has.

const record = (rules: Partial<BookingRules> = {}, bookingMode: "instant" | "request" | "soon" = "instant") => ({
  bookingMode,
  requireLoginToBook: false,
  rules: { ...DEFAULT_RULES, ...rules },
});
const NOW = Date.UTC(2036, 0, 5, 8);
const saved = (from: ReturnType<typeof record>, edit: Partial<RulesDraft> = {}, hasPlan = false) =>
  changeRules({ rules: from.rules, timezone: "Europe/Berlin", week: { 1: [{ start: "09:00", end: "17:00" }] }, slotMinutes: 60, turnoverMinutes: 0 }, changeOf({ ...draftOf(from), ...edit }, hasPlan), NOW);

const EVERYTHING: Partial<BookingRules> = {
  ahead: { kind: "dates", from: "2036-06-01", to: "2036-08-31" },
  noticeMinutes: 2_880,
  email: "required",
  askWithinHours: 48,
  bookingsPerPerson: 3,
  bookingsPerDay: 8,
  bookingsPerWeek: 30,
  mostTogether: 6,
  holdsPerPerson: 1,
  cancel: { kind: "until", hours: 12 },
  questions: [
    { id: "q_1", kind: "short_text", label: "Club", required: true },
    { id: "q_2", kind: "number", label: "People", required: false, min: 0, max: null },
    { id: "q_3", kind: "choice", label: "Where", required: true, options: ["Inside", "Outside"] },
    { id: "q_4", kind: "yes_no", label: "First time?", required: false },
  ],
};

describe("saving without touching anything changes nothing", () => {
  test.each([
    ["the defaults", record()],
    ["everything set", record(EVERYTHING, "soon")],
    ["a notice that is no whole hour", record({ noticeMinutes: 90 })],
  ])("%s", (_, from) => {
    expect(saved(from, {}, true)).toEqual({ ok: true, value: from.rules });
    expect(saved(from, {}, false)).toEqual({ ok: true, value: from.rules });
  });
});

test("the notice is shown in the largest unit that fits", () => {
  const shown = (noticeMinutes: number) => {
    const { notice, noticeUnit } = draftOf(record({ noticeMinutes }));
    return `${notice} ${noticeUnit}`;
  };
  expect([0, 45, 90, 120, 1_440, 1_500, 4_320].map(shown)).toEqual(["0 hours", "45 minutes", "90 minutes", "2 hours", "1 days", "25 hours", "3 days"]);
});

describe("what is typed", () => {
  test("an empty limit is no limit, and an empty number that is needed is refused at its field", () => {
    expect(saved(record(EVERYTHING), { bookingsPerPerson: " ", bookingsPerDay: "", mostTogether: "" }, true)).toMatchObject({ ok: true, value: { bookingsPerPerson: null, bookingsPerDay: null, mostTogether: null } });
    expect(saved(record(), { aheadDays: "" })).toMatchObject({ ok: false, fields: { "ahead.days": expect.any(String) } });
    expect(saved(record(), { cancelKind: "until", cancelHours: "" })).toMatchObject({ ok: false, fields: { "cancel.hours": expect.any(String) } });
    expect(saved(record(), { notice: "" })).toMatchObject({ ok: true, value: { noticeMinutes: 0 } });
  });

  test("letters, fractions and numbers above what the site allows are refused at their field", () => {
    for (const [field, typed] of [
      ["bookingsPerPerson", "three"],
      ["bookingsPerDay", "1.5"],
      ["bookingsPerWeek", "0"],
      ["mostTogether", "11"],
      ["holdsPerPerson", "3"],
    ] as const) expect(saved(record(), { [field]: typed }, true)).toMatchObject({ ok: false, fields: { [field]: expect.any(String) } });
    expect(saved(record(), { aheadDays: "366" })).toMatchObject({ ok: false, fields: { "ahead.days": expect.stringContaining("limit of this site") } });
  });

  test("a decimal comma", () => {
    expect(saved(record(), { notice: "2,5", noticeUnit: "hours" })).toMatchObject({ ok: true, value: { noticeMinutes: 150 } });
    expect(saved(record(), { notice: "1.000", noticeUnit: "minutes" })).toMatchObject({ ok: false, fields: { noticeMinutes: expect.any(String) } });
    expect(saved(record(), { bookingsPerDay: "2,5" })).toMatchObject({ ok: false, fields: { bookingsPerDay: "Enter a whole number." } });
    expect(saved(record(), { questions: [{ ...newQuestion(), kind: "number", label: "Metres", min: "0,5", max: "2,5" }] })).toMatchObject({ ok: true, value: { questions: [{ min: 0.5, max: 2.5 }] } });
  });

  test("rules nobody can book under are refused at their field", () => {
    expect(saved(record(), { aheadDays: "7", notice: "14", noticeUnit: "days" })).toMatchObject({ ok: false, fields: { noticeMinutes: expect.stringContaining("Nobody could book") } });
    expect(saved(record(), { aheadKind: "dates", aheadFrom: "0027-01-05", aheadTo: "2036-02-05" })).toMatchObject({ ok: false, fields: { "ahead.from": "Check the year." } });
  });

  test("a rule that is not on the screen cannot be in the way", () => {
    expect(saved(record(), { askWithinHours: "x", mostTogether: "x" })).toMatchObject({ ok: true });
    expect(saved(record(), { mode: "soon", askWithinHours: "x" })).toMatchObject({ ok: false, fields: { askWithinHours: expect.any(String) } });
  });

  test("a new question gets an id, and one without its words is refused at its field", () => {
    const wrong = saved(record(), { questions: [{ ...newQuestion(), label: "Club" }, newQuestion()] });
    expect(wrong).toMatchObject({ ok: false, fields: { "questions.1.label": expect.any(String) } });
    const right = saved(record(), { questions: [{ ...newQuestion(), kind: "choice", label: "Where", options: "Inside\n\n  Outside \n" }] });
    expect(right).toMatchObject({ ok: true, value: { questions: [{ id: expect.any(String), options: ["Inside", "Outside"] }] } });
  });
});
