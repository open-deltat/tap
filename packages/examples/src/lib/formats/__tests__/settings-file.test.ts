import { describe, expect, test } from "bun:test";
import { DEFAULT_RULES } from "../../booking-rules";
import { isSettingsFile, noteOf, readSettings, settingsFile, type OwnBooking, type OwnCalendar } from "../settings-file";

const AT = Date.parse("2027-01-04T09:00:00Z");
const booking = (id: string, more: Partial<OwnBooking> = {}): OwnBooking => ({ id, start: "2027-01-05T09:00:00.000Z", end: "2027-01-05T10:00:00.000Z", name: "Ada", email: null, note: null, ...more });
const calendar = (more: Partial<OwnCalendar> = {}): OwnCalendar => ({
  id: "C1", name: "Court 1", timezone: "Europe/Berlin", week: { 1: [{ start: "09:00", end: "17:00" }] }, slotMinutes: 60, capacity: 1, bufferMinutes: 0, takesMeetingRequests: false,
  rules: DEFAULT_RULES, requireLoginToBook: false, price: null, display: "appointments", listing: null, plan: null, people: null, closed: [], bookings: [booking("B1")], ...more,
});
const turn = async () => {};
const written = (...calendars: OwnCalendar[]) => settingsFile({ exportedAt: AT, calendars });
/** The file with something changed by hand. */
const tampered = (change: (file: { version: unknown; calendars: Record<string, unknown>[] } & Record<string, unknown>) => void) => {
  const file = JSON.parse(written(calendar()));
  change(file);
  return readSettings(JSON.stringify(file), turn);
};

describe("the settings file", () => {
  test("gives back what was written, odd names and all", async () => {
    const calendars = [
      calendar({ bookings: [booking("B1", { name: '=1+1, "Zoë" 👩‍👩‍👧\nO’Brien', note: "a;b\\c", paid: { cents: 2_000, currency: "EUR" } }), booking("B2", { name: null, wholeDay: true }), booking("B3", { places: 3, answers: [{ question: "Any allergies?", answer: "Nuts,\nand milk" }] })] }),
      calendar({ id: "C2", takesMeetingRequests: "when_soon", rules: { ...DEFAULT_RULES, noticeMinutes: 120, cancel: { kind: "until", hours: 24 }, questions: [{ id: "q_1", kind: "choice", label: "Which?", required: true, options: ["A", "B"] }] }, price: { cents: 0, currency: "CHF" }, week: {}, closed: [{ start: "2027-01-06T00:00:00.000Z", end: "2027-01-07T00:00:00.000Z" }], listing: { kind: "sport/tennis-court", place: "Essen", lat: 51.4, lon: 7 } }),
    ];
    const text = written(...calendars);
    expect(isSettingsFile(text)).toBe(true);
    expect(await readSettings(text, turn)).toEqual({ ok: true, value: { exportedAt: AT, calendars } });
  });

  test("is refused from a newer version, with what to do about it", async () => {
    expect(await tampered((f) => { f.version = 3; })).toMatchObject({ ok: false, error: expect.stringContaining("newer version") });
  });

  test("one written before there were lists of people is still read", async () => {
    const old = await tampered((f) => { f.version = 1; for (const c of f.calendars) delete c.people; });
    expect(old).toMatchObject({ ok: true, value: { calendars: [{ name: "Court 1", people: null }] } });
  });

  test("a list of people keeps names, prices and own hours, and is refused with an id or too long", async () => {
    const people = [{ name: "Ada", people: 1, priceCents: 4_000, week: { 2: [{ start: "14:00", end: "18:00" }] } }, { name: "Room 1", people: 8, priceCents: null, week: null }];
    const calendars = [calendar({ people })];
    expect(await readSettings(written(...calendars), turn)).toEqual({ ok: true, value: { exportedAt: AT, calendars } });
    for (const wrong of [[], [{ ...people[0], id: "C9" }], Array.from({ length: 31 }, (_, i) => ({ name: `Room ${i}` }))]) {
      expect(await tampered((f) => { Object.assign(f.calendars[0] ?? {}, { people: wrong }); })).toMatchObject({ ok: false });
    }
  });

  test("claims nothing it has no word for", async () => {
    for (const claim of ["owner", "createdAt", "notOpenYet", "partOf", "example", "rulesUnread"]) {
      expect(await tampered((f) => { Object.assign(f.calendars[0] ?? {}, { [claim]: "somebody" }); })).toMatchObject({ ok: false, error: expect.stringContaining("changed by hand") });
    }
    expect(await tampered((f) => { Object.assign((f.calendars[0]?.bookings as object[])[0] ?? {}, { account: "iss#sub" }); })).toMatchObject({ ok: false, error: expect.stringContaining("calendars, 0, bookings, 0") });
  });

  test("is refused with a value nothing here can be", async () => {
    const values: readonly (readonly [string, unknown])[] = [["price", { cents: -1, currency: "EUR" }], ["price", { cents: 1.5, currency: "EUR" }], ["capacity", 1e400], ["slotMinutes", "60"], ["week", { 9: [] }], ["bookings", null], ["takesMeetingRequests", "sometimes"], ["rules", {}], ["rules", { ...DEFAULT_RULES, noticeMinutes: -1 }], ["rules", { ...DEFAULT_RULES, ahead: { kind: "days", days: 9_999 } }], ["rules", { ...DEFAULT_RULES, owner: "somebody" }], ["closed", [{ start: "soon", end: "later" }]]];
    for (const [field, value] of values) expect(await tampered((f) => { Object.assign(f.calendars[0] ?? {}, { [field]: value }); })).toMatchObject({ ok: false });
  });

  test("is refused where it is no such file, cut off or empty", async () => {
    for (const text of ["", "{", "[]", "null", '{"format":"deltat-calendars"}', written(calendar()).slice(0, -5)]) expect(await readSettings(text, turn)).toMatchObject({ ok: false });
    expect(isSettingsFile("start,end,name")).toBe(false);
  });

  test("nesting a stranger made endless stops nothing else", async () => {
    expect(await readSettings(`{"format":"deltat-calendars","version":1,"calendars":${"[".repeat(200_000)}`, turn)).toMatchObject({ ok: false });
  });
});

test("a payment comes first in the note, so that nothing longer cuts it off", () => {
  expect([noteOf({ note: "By phone", paid: { cents: 2_050, currency: "EUR" } }), noteOf({ note: null }), noteOf({ note: "By phone" })]).toEqual(["paid by card: €20.50, By phone", null, "By phone"]);
});
