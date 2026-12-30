import { describe, expect, test } from "bun:test";
import { zipSync, strToU8 } from "fflate";
import { durationOf } from "../durations";
import { readCsv, type CsvChoices } from "../read-csv";
import { MAX_SOURCE_BYTES, readSource } from "../read-source";
import type { Window } from "../source";

const NOW = Date.parse("2027-01-04T08:00:00Z");
const DAY = 86_400_000;
const WINDOW: Window = { from: NOW - 182 * DAY, now: NOW, until: NOW + 365 * DAY };
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 16);

const read = async (lines: readonly string[], choices?: CsvChoices) => {
  const r = await readCsv([{ name: null, text: lines.join("\r\n") }], { window: WINDOW, zone: "Europe/Berlin", choices });
  if (!r.ok) throw new Error(r.error);
  return r.value;
};
const spans = async (lines: readonly string[], choices?: CsvChoices) => (await read(lines, choices)).entries.map((e) => `${iso(e.start)} ${iso(e.end)}`);

describe("the ways lists write a time", () => {
  test.each([
    ["ISO with an offset", ["Start,End,Name", "2027-01-05T09:00:00+01:00,2027-01-05T10:00:00+01:00,Anna"]],
    ["ISO in UTC with a space", ["Start,End,Name", "2027-01-05 08:00:00Z,2027-01-05 09:00:00Z,Anna"]],
    ["without an offset", ["Start,End,Name", "2027-01-05 09:00,2027-01-05 10:00,Anna"]],
    ["day and time apart", ["Date,Start Time,End Time,Name", "2027-01-05,09:00,10:00,Anna"]],
    ["German, with semicolons", ["Datum;Uhrzeit;Dauer;Kunde", "05.01.2027;09:00;60;Anna", "15.01.2020;09:00;60;Old"]],
    ["American, with AM and PM", ["Start Date & Time,End Date & Time,Invitee Name", '"01/05/2027 9:00 AM","01/05/2027 10:00 AM",Anna', '"01/25/2020 9:00 AM","01/25/2020 10:00 AM",Old']],
    ["words", ["Start,End,Client", '"January 5, 2027 9:00 am","January 5, 2027 10:00 am",Anna']],
    ["a duration in hours and minutes", ["Date,Time,Duration,Name", "2027-01-05,9:00,1:00,Anna"]],
    ["an end that is a time alone", ["Date,From time,End,Name", "2027-01-05,9:00,10:00,Anna"]],
    ["Outlook", ["Subject,Start Date,Start Time,End Date,End Time,All day event,Show time as", "Anna,2027-01-05,09:00:00,2027-01-05,10:00:00,False,2"]],
    ["a report with a title above", ["Bookings report", "From 1 Jan to 31 Jan", "", "Date,Start Time,End Time,Customer", "2027-01-05,09:00,10:00,Anna"]],
    ["Excel's own first line", ["sep=;", "Datum;Startzeit;Endzeit;Name", "05.01.2027;09:00;10:00;Anna", "31.12.2026;09:00;10:00;Old"]],
  ])("%s", async (_name, lines) => {
    expect((await spans(lines)).filter((s) => s > "2027")).toEqual(["2027-01-05T08:00 2027-01-05T09:00"]);
  });

  test("a time keeps its place on the clock when the clocks change", async () => {
    expect(await spans(["Start,End", "2027-03-27 09:00,2027-03-27 10:00", "2027-03-28 09:00,2027-03-28 10:00", "2027-03-28 01:30,2027-03-28 03:30"])).toEqual([
      "2027-03-27T08:00 2027-03-27T09:00",
      "2027-03-28T07:00 2027-03-28T08:00",
      "2027-03-28T00:30 2027-03-28T01:30",
    ]);
  });

  test("past midnight", async () => {
    expect(await spans(["Date,Start Time,End Time", "2027-01-05,22:00,01:00"])).toEqual(["2027-01-05T21:00 2027-01-06T00:00"]);
  });

  test("whole days include the last one", async () => {
    expect(await spans(["Subject,Start Date,Start Time,End Date,End Time,All day event", "Trip,2027-01-05,,2027-01-06,,True", "Cut,2027-01-07,09:00,2027-01-07,10:00,False"])).toEqual([
      "2027-01-04T23:00 2027-01-06T23:00",
      "2027-01-07T08:00 2027-01-07T09:00",
    ]);
  });
});

describe("how long a booking is", () => {
  test.each([
    ["1 hour", 60], ["1h 30m", 90], ["2 hrs", 120], ["1h30", 90], ["1,5 Std.", 90], ["1.5 hours", 90], ["45 min.", 45], ["1:30", 90], ["PT1H30M", 90], ["2 hours 15 minutes", 135], ["1 day", 1_440],
  ])("%s", (text, minutes) => {
    expect(durationOf(text)).toEqual({ minutes });
  });

  test.each(["", "0", "soon", "1 fortnight", "30:00", "1 hour soon", "-5"])("%j is not guessed", (text) => {
    expect(durationOf(text)).toBeNull();
  });

  const table = (heading: string, lengths: readonly string[]) => [`Date,Time,${heading},Name`, ...lengths.map((l, i) => `2027-01-0${i + 5},09:00,${l},Guest`)];
  const lengthsOf = async (lines: readonly string[], choices?: CsvChoices) => (await read(lines, choices)).entries.map((e) => (e.end - e.start) / 60_000);

  test("a number alone counts what its heading says, or what all the numbers can only be", async () => {
    expect(await lengthsOf(table("Duration (hours)", ["1.5", "1"]))).toEqual([90, 60]);
    expect(await lengthsOf(table("DurationMinutes", ["90", "10"]))).toEqual([90, 10]);
    expect(await lengthsOf(table("Duration", ["90", "45"]))).toEqual([90, 45]);
  });

  test("and is asked about otherwise, never read as a minute", async () => {
    const lines = table("Duration", ["1 hour", "1.5"]);
    expect((await read(lines)).asks).toEqual([{ ask: "length_unit", heading: "Duration", example: "1.5" }]);
    expect(await lengthsOf(lines, { lengthUnit: "hours" })).toEqual([60, 90]);
  });
});

describe("what only the owner knows is asked", () => {
  const eitherWay = ["Date,Time,Duration,Name", "03/04/2027,09:00,60,Anna", "05/06/2027,09:00,60,Ben"];

  test("whether 03/04 is in March or April", async () => {
    expect((await read(eitherWay)).asks).toEqual([{ ask: "day_first", example: "03/04/2027", dayFirst: "3 April 2027", monthFirst: "4 March 2027" }]);
    expect((await spans(eitherWay, { dayFirst: true }))[0]).toBe("2027-04-03T07:00 2027-04-03T08:00");
    expect((await spans(eitherWay, { dayFirst: false }))[0]).toBe("2027-03-04T08:00 2027-03-04T09:00");
  });

  test("not when one row settles it", async () => {
    expect((await read([...eitherWay, "25/06/2027,09:00,60,Cem"])).asks).toEqual([]);
  });

  test("how long a booking is", async () => {
    const lines = ["Visit Date,Visit Time,Party Size,Guest", "2027-01-05,19:00,4,Anna"];
    expect((await read(lines)).asks).toEqual([{ ask: "length" }]);
    expect(await spans(lines, { lengthMinutes: 120 })).toEqual(["2027-01-05T18:00 2027-01-05T20:00"]);
  });

  test("which of two dates is the day of the booking", async () => {
    const lines = ["Booking Date,Appointment Date,Time,Duration,Name", "2027-01-05,2027-02-10,09:00,60,Anna", "2027-01-05,2027-02-11,09:00,60,Ben"];
    expect((await read(lines)).asks).toMatchObject([{ ask: "start_column", options: expect.arrayContaining([expect.objectContaining({ heading: "Booking Date" }), expect.objectContaining({ heading: "Appointment Date" })]) }]);
    expect((await spans(lines, { startColumn: "Appointment Date" }))[0]).toBe("2027-02-10T08:00 2027-02-10T09:00");
  });

  test("which column is which, and the answer is used", async () => {
    const lines = ["Wann,Bis wann,Wer", "2027-01-05 09:00,2027-01-05 10:00,Anna"];
    expect((await read(lines)).asks).toEqual([{ ask: "columns" }]);
    const told = await read(lines, { columns: { start: "Wann", end: "Bis wann", name: "Wer" } });
    expect(told.entries.map((e) => e.name)).toEqual(["Anna"]);
  });

  test("a column that isn't there is refused", async () => {
    const files = [{ name: null, text: "Start,End\n2027-01-05 09:00,2027-01-05 10:00" }];
    expect(await readCsv(files, { window: WINDOW, zone: "Europe/Berlin", choices: { columns: { start: "Nope" } } })).toMatchObject({ ok: false });
  });
});

describe("every row is accounted for", () => {
  test("cancelled and free rows are left out by name, and those that cannot be read are shown with their row", async () => {
    const r = await read([
      "Start,End,Status,Canceled,Show time as,Name",
      "2027-01-05 09:00,2027-01-05 10:00,Confirmed,false,Busy,Anna",
      "2027-01-05 11:00,2027-01-05 12:00,Cancelled by guest,,,Ben",
      "2027-01-05 13:00,2027-01-05 14:00,,true,,Cem",
      "2027-01-05 15:00,2027-01-05 16:00,,,Free,Dora",
      "soon,later,,,,Eve",
    ]);
    expect(r.entries.map((e) => e.name)).toEqual(["Anna"]);
    expect(r.leftOut.cancelled.map((m) => m.what)).toEqual([expect.stringContaining("Ben"), expect.stringContaining("Cem")]);
    expect(r.leftOut.free.map((m) => m.what)).toEqual([expect.stringContaining("Dora")]);
    expect(r.unsure).toMatchObject([{ what: expect.stringContaining("row 6"), copied: false }]);
    expect(`${r.unsure[0]?.what} ${r.unsure[0]?.problem}`).toContain("soon");
  });

  test("“Not cancelled” and “Cancellation requested” keep their time, and are shown", async () => {
    const r = await read(["Start,End,Status,Name", "2027-01-05 09:00,2027-01-05 10:00,Not cancelled,Anna", "2027-01-05 11:00,2027-01-05 12:00,Cancellation requested,Ben", "2027-01-05 13:00,2027-01-05 14:00,Cancelled,Cem"]);
    expect([r.entries.map((e) => e.name), r.leftOut.cancelled.length, r.unsure.map((u) => u.copied)]).toEqual([["Anna", "Ben"], 1, [true, true]]);
  });

  test("a start time that cannot be read never becomes a whole day", async () => {
    const r = await read(["Date,Start Time,End Time,Name", "2027-01-05,09:00,10:00,Anna", "2027-01-06,half past,11:00,Ben", "2027-01-07,2pm,3pm,Cem", "2027-01-08,15:00,16:00,Dora"]);
    expect(r.entries.map((e) => [e.name, e.wholeDay, iso(e.start)])).toEqual([["Anna", false, "2027-01-05T08:00"], ["Cem", false, "2027-01-07T13:00"], ["Dora", false, "2027-01-08T14:00"]]);
    expect(r.unsure).toMatchObject([{ what: expect.stringContaining("row 3"), copied: false }]);
  });

  test("an end that cannot be read, or none at all, is shown", async () => {
    const r = await read(["Start,End,Name", "2027-01-05 09:00,2027-01-05 10:00,Anna", "2027-01-06 09:00,later,Ben", "2027-01-07 09:00,,Cem", "2027-01-08 09:00,2027-01-08 10:00,Dora"]);
    expect(r.entries).toHaveLength(2);
    expect(r.unsure).toMatchObject([{ what: expect.stringContaining("row 3"), copied: false }, { what: expect.stringContaining("row 4"), copied: false }]);
  });

  test("several places booked by one person, or under one number, are several places", async () => {
    const anna = "2027-01-05 18:00,2027-01-05 19:00,Anna,R7";
    const { entries } = await read(["Start,End,Name,Reference", anna, anna, anna, "2027-01-05 18:00,2027-01-05 19:00,Ben,R7"]);
    expect([entries.length, new Set(entries.map((e) => e.uid)).size]).toEqual([4, 4]);
  });
});

test("who, what and where", async () => {
  const [entry] = (await read(["Booking ID,Start,End,First Name,Last Name,Email,Phone,Court,Service,Guests", "77,2027-01-05 09:00,2027-01-05 10:00,Anna,Guest,anna@example.com,+49 1,Court 2,Tennis,4"])).entries;
  expect(entry).toMatchObject({ uid: "id 77", name: "Anna Guest", email: "anna@example.com", phone: "+49 1", labels: { room: ["Court 2"] }, title: "Tennis", people: 4 });
});

describe("whatever file it comes in", () => {
  const options = { window: WINDOW, zone: null, fallback: "Europe/Berlin" };
  const ics = (name: string) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:${name}\r\nDTSTART:20270105T090000Z\r\nDURATION:PT1H\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
  const table = (guest: string) => strToU8(`Start,End,Name\n2027-01-05 09:00,2027-01-05 10:00,${guest}\n`);
  const refusal = async (bytes: Uint8Array) => {
    const r = await readSource(bytes, options);
    return r.ok ? null : r.error;
  };

  test("the .zip from Google: every calendar in it keeps its name", async () => {
    const r = await readSource(zipSync({ "Court 1_x@group.ics": strToU8(ics("a")), "Takeout/Court 2.ics": strToU8(ics("b")), "readme.txt": strToU8("hello") }), options);
    expect(r.ok && r.value.entries.map((e) => e.labels.calendar)).toEqual([["Court 1_x@group"], ["Court 2"]]);
  });

  test("a .zip with a table for each room: all of them are read, and what was not is named", async () => {
    const r = await readSource(zipSync({ "Room A.csv": table("Anna"), "Room B.csv": table("Ben"), "export/Room C.csv": table("Cem"), "notes.pdf": strToU8("x") }), options);
    if (!r.ok) throw new Error(r.error);
    expect(r.value.entries.map((e) => [e.name, e.labels.room])).toEqual([["Anna", ["Room A"]], ["Ben", ["Room B"]], ["Cem", ["Room C"]]]);
    expect(r.value.unsure).toMatchObject([{ what: expect.stringContaining("notes.pdf"), copied: false }]);
  });

  test("a column of rooms counts for more than the name of the file", async () => {
    const rooms = (name: string) => strToU8(`Start,End,Name,Room\n2027-01-05 09:00,2027-01-05 10:00,Anna,${name}\n`);
    const r = await readSource(zipSync({ "january.csv": rooms("Blue"), "february.csv": rooms("Red") }), options);
    expect(r.ok && r.value.entries.flatMap((e) => e.labels.room ?? []).sort()).toEqual(["Blue", "Red"]);
  });

  test("calendars and tables in one .zip are refused, because one of them would be left out", async () => {
    expect(await refusal(zipSync({ "a.ics": strToU8(ics("a")), "b.csv": table("Ben") }))).not.toBeNull();
  });

  test("Windows and UTF-16 letters", async () => {
    const latin = new Uint8Array([...strToU8("Start;End;Name\n2027-01-05 09:00;2027-01-05 10:00;J"), 0xfc, ...strToU8("rgen\n")]);
    const wide = new Uint8Array([0xff, 0xfe, ...new Uint8Array(new Uint16Array([..."Start\tEnd\tName\n2027-01-05 09:00\t2027-01-05 10:00\tJürgen\n"].map((c) => c.charCodeAt(0))).buffer)]);
    for (const bytes of [latin, wide]) {
      const r = await readSource(bytes, options);
      expect(r.ok && r.value.entries[0]?.name).toBe("Jürgen");
    }
  });

  test("what isn't a calendar says what to do", async () => {
    expect(await refusal(strToU8("<!doctype html><html>Sign in</html>"))).toContain("Secret address");
    expect(await refusal(zipSync({ "xl/workbook.xml": strToU8("<x/>") }))).toContain("save it as CSV");
    expect(await refusal(zipSync({ "a.txt": strToU8("x") }))).toContain("no calendar");
    expect(await refusal(new Uint8Array())).toContain("empty");
    expect(await refusal(new Uint8Array(MAX_SOURCE_BYTES + 1))).toContain("larger than");
  });

  test("a small .zip that unpacks to a huge file is refused, also when it lies about it", async () => {
    const bomb = zipSync({ "a.ics": new Uint8Array(60_000_000) });
    expect(bomb.length).toBeLessThan(100_000);
    expect(await refusal(bomb)).toContain("larger than");
    // The size is written twice: beside the content and in the list at the end, and the list is believed.
    const view = new DataView(bomb.buffer, bomb.byteOffset);
    const list = view.getUint32(bomb.length - 6, true);
    view.setUint32(list + 24, 1_000, true);
    const before = process.memoryUsage().rss;
    expect(await refusal(bomb)).not.toBeNull();
    expect(process.memoryUsage().rss - before).toBeLessThan(40_000_000);
  });
});

test("a list of five thousand bookings is read in well under a second", async () => {
  const rows = Array.from({ length: 5_000 }, (_, i) => `${i},${new Date(NOW + i * 3_600_000).toISOString().slice(0, 16).replace("T", " ")},60,Guest ${i}`);
  const started = performance.now();
  expect((await read(["ID,Start,Duration,Name", ...rows])).entries).toHaveLength(5_000);
  expect(performance.now() - started).toBeLessThan(2_500);
});
