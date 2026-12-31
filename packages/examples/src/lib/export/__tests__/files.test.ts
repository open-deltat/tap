import { describe, expect, test } from "bun:test";
import { unzipSync } from "fflate";
import Papa from "papaparse";
import { DEFAULT_RULES } from "../../booking-rules";
import { collapseDisplayText } from "../../display-text";
import type { OwnBooking, OwnCalendar } from "../../formats/settings-file";
import { readSource } from "../../import/read-source";
import { fileNames, filesOf } from "../files";
import { zipped } from "../zip";

const NOW = Date.parse("2026-10-01T08:00:00Z");
const turn = async () => {};
const booking = (id: string, start: string, end: string, more: Partial<OwnBooking> = {}): OwnBooking => ({ id, start: `${start}:00.000Z`, end: `${end}:00.000Z`, name: "Ada", email: null, note: null, ...more });
const calendar = (name: string, bookings: readonly OwnBooking[], more: Partial<OwnCalendar> = {}): OwnCalendar => ({
  id: `C-${name}`, name, timezone: "Europe/Berlin", week: {}, slotMinutes: 60, capacity: 1, bufferMinutes: 0, takesMeetingRequests: false, rules: DEFAULT_RULES, requireLoginToBook: false, price: null, display: "appointments", listing: null, plan: null, closed: [], bookings: [...bookings], ...more,
});
const files = async (...calendars: OwnCalendar[]) => new Map((await filesOf({ exportedAt: NOW, calendars }, turn)).map((f) => [f.name, f.text]));
const rows = async (...calendars: OwnCalendar[]) => Papa.parse<Record<string, string>>((await files(...calendars)).get("bookings.csv")?.slice(1) ?? "", { header: true }).data;
const window = { from: NOW - 1, now: NOW, until: NOW + 365 * 86_400_000 };
const read = async (text: string) => {
  const r = await readSource(new TextEncoder().encode(text), { window, zone: "Europe/Berlin", fallback: "UTC" });
  if (!r.ok) throw new Error(r.error);
  return r.value;
};

/** The night of 25 October 2026 has the hour from 02:00 twice. */
const TWICE = [booking("a", "2026-10-25T00:30", "2026-10-25T01:00"), booking("b", "2026-10-25T01:30", "2026-10-25T02:00")];

describe("the table", () => {
  test("has times as the owner reads them, and the offset only in the hour that a night has twice", async () => {
    const table = await rows(calendar("Court", [booking("x", "2026-10-20T08:00", "2026-10-20T09:00"), ...TWICE]));
    expect(table.map((r) => [r.start, r.end])).toEqual([["2026-10-20 10:00", "2026-10-20 11:00"], ["2026-10-25 02:30+02:00", "2026-10-25 02:00+01:00"], ["2026-10-25 02:30+01:00", "2026-10-25 03:00"]]);
  });

  test("has the offset everywhere beside a calendar with another clock", async () => {
    const at = booking("x", "2026-10-20T08:00", "2026-10-20T09:00");
    expect((await rows(calendar("Here", [at]), calendar("There", [at], { timezone: "America/New_York" }))).map((r) => [r.room, r.start])).toEqual([["Here", "2026-10-20 10:00+02:00"], ["There", "2026-10-20 04:00-04:00"]]);
  });

  test("runs no formula, and keeps commas, quotes, breaks and emoji", async () => {
    const [formula, odd] = await rows(calendar("Court", [booking("a", "2026-10-20T08:00", "2026-10-20T09:00", { name: "=1+1" }), booking("b", "2026-10-21T08:00", "2026-10-21T09:00", { name: 'Zoë, "Z" 👩‍👩‍👧', note: "one\ntwo" })]));
    expect([formula?.name, odd?.name, odd?.note]).toEqual(["'=1+1", 'Zoë, "Z" 👩‍👩‍👧', "one\ntwo"]);
  });

  test("is one our own reader takes, with a row for each table", async () => {
    const plan = { width: 20, height: 20, marks: [], items: ["T1", "T2"].map((name, i) => ({ name, people: 2, priceCents: null, shape: "rect" as const, x: i * 8, y: 0, width: 4, height: 4, turn: 0 })) };
    const text = (await files(calendar("Café", [booking("a", "2026-10-25T00:30", "2026-10-25T01:00", { tables: ["T1", "T2"] })], { plan }))).get("bookings.csv") ?? "";
    const table = await read(text);
    expect([table.kind, table.entries.map((e) => [e.labels.room, new Date(e.start).toISOString(), e.name])]).toEqual(["table", [[["T1"], "2026-10-25T00:30:00.000Z", "Ada"], [["T2"], "2026-10-25T00:30:00.000Z", "Ada"]]]);
  });
});

describe("the .ics", () => {
  test("says the same to a reader as the calendar does", async () => {
    const all = [...TWICE, booking("day", "2026-12-23T23:00", "2026-12-26T23:00", { name: "Closed over Christmas", wholeDay: true }), booking("odd", "2026-11-03T22:30", "2026-11-04T01:00", { name: "Zoë; Ada\\Bo, 👩‍👩‍👧 =1+1", email: "zoe@example.com", note: "Table 4\rBEGIN:VEVENT\nby phone" })];
    const text = (await files(calendar("Court: a/b", all))).get("Court- a-b.ics") ?? "";
    const { entries } = await read(text);
    // Reading turns what joins an emoji family into a space, as for every name on this site.
    expect(entries.map((e) => [e.uid.split("@")[0], new Date(e.start).toISOString(), new Date(e.end).toISOString(), e.wholeDay, e.title])).toEqual(all.map((b) => [b.id, b.start, b.end, b.wholeDay ?? false, collapseDisplayText(b.name ?? "")]));
    expect(text).toContain("DTSTART;VALUE=DATE:20261224\r\nDTEND;VALUE=DATE:20261227");
    expect(text.split("\r\n").filter((l) => l === "BEGIN:VEVENT")).toHaveLength(all.length);
    // Nobody is invited, or a calendar program writes to them.
    expect(text).not.toContain("ATTENDEE");
  });

  test("names what is closed", async () => {
    const text = (await files(calendar("Court", [], { closed: [{ start: "2026-12-24T08:00:00.000Z", end: "2026-12-24T12:00:00.000Z" }] }))).get("Court.ics") ?? "";
    expect(text).toContain("SUMMARY:Closed");
  });
});

test("what a guest answered is with the note, in the .ics and in the table", async () => {
  const asked = booking("a", "2026-10-20T08:00", "2026-10-20T09:00", { note: "By phone", answers: [{ question: "Any allergies?", answer: "Nuts" }, { question: "How many?", answer: "4" }] });
  const text = (await files(calendar("Court", [asked]))).get("Court.ics") ?? "";
  expect(text).toContain("DESCRIPTION:By phone\\nAny allergies?: Nuts\\nHow many?: 4");
  expect((await rows(calendar("Court", [asked]))).map((r) => r.note)).toEqual(["By phone\nAny allergies?: Nuts\nHow many?: 4"]);
});

test("every calendar gets a file name that every computer takes", () => {
  expect(fileNames(["Court", "court", "Court 2", "Court", "a/b", "../..", "CON", "nul.txt", "???", "End.", "日本 🎾", "."])).toEqual(["Court", "court 2", "Court 2 2", "Court 3", "a-b", "-", "Calendar CON", "Calendar nul.txt", "---", "End", "日本 🎾", "Calendar"]);
});

test("the .zip opens again, in pieces or whole", async () => {
  const long = "Zoë 👩‍👩‍👧 ".repeat(20_000);
  const bytes = await zipped([{ name: "Größe 🎾.ics", text: long }, { name: "empty.csv", text: "" }], { at: NOW, turn });
  const back = unzipSync(bytes);
  expect(Object.entries(back).map(([name, content]) => [name, new TextDecoder().decode(content) === (name === "empty.csv" ? "" : long)])).toEqual([["Größe 🎾.ics", true], ["empty.csv", true]]);
});
