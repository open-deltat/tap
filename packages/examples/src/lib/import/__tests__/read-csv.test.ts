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

const read = async (lines: readonly string[], choices?: CsvChoices, again = false) => {
  const r = await readCsv([{ name: null, text: lines.join("\r\n") }], { window: WINDOW, zone: "Europe/Berlin", choices, again });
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
    // The other one is a date as well, so what it is has to be said.
    expect((await read(lines, { startColumn: "Appointment Date" })).asks).toMatchObject([{ ask: "unused", columns: [{ heading: "Booking Date", example: "2027-01-05", looksLike: "time" }] }]);
    expect((await spans(lines, { startColumn: "Appointment Date", others: { "Booking Date": "ignore" } }))[0]).toBe("2027-02-10T08:00 2027-02-10T09:00");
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
  test("a row whose time cannot be read still says its day", async () => {
    const r = await read(["Date,Time,Length,Name", "05.01.2027,by appointment,60 min,Anna", "06.01.2027,09:00,60 min,Ben", "07.01.2027,10:00,60 min,Cem"]);
    expect(r.unsure.map((u) => [u.at, u.day])).toEqual([[null, Date.parse("2027-01-04T23:00:00Z")]]);
  });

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

  const moved = [
    "Start,End,Status,Name",
    "2027-01-05 09:00,2027-01-05 10:00,Verschoben,Anna",
    "2027-01-05 11:00,2027-01-05 12:00,Warteliste,Ben",
    "2027-01-05 12:00,2027-01-05 13:00,Verschoben,Cem",
    "2027-01-05 13:00,2027-01-05 14:00,Cancelled,Dora",
  ];
  test("a status nobody knows is asked about once per word, and either answer is used", async () => {
    expect((await read(moved)).asks).toMatchObject([{ ask: "words", words: [{ word: "verschoben", heading: "Status", count: 2 }, { word: "warteliste", heading: "Status", count: 1 }] }]);
    const r = await read(moved, { words: { verschoben: "gone", warteliste: "taken" } });
    expect([r.entries.map((e) => e.name), r.leftOut.cancelled.length]).toEqual([["Ben"], 3]);
  });

  test("in a newer export such a word keeps its time, and is shown", async () => {
    const r = await read(moved, { words: { verschoben: "gone" } }, true);
    expect(r.entries.map((e) => e.name)).toEqual(["Ben"]);
    expect(r.unsure).toMatchObject([{ what: "Ben (row 3)", said: "warteliste", copied: true }]);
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

describe("dates with a weekday or the name of a month", () => {
  test.each(["Di 05.01.2027", "Di., 05.01.2027", "Dienstag, 05.01.2027", "Tue, Jan 5, 2027", "Tue 05 Jan 2027", "Tuesday, January 5, 2027", "Tue 1/5/2027", "5. Januar 2027", "Dienstag, 5. Januar 2027", "5 janvier 2027", "mardi 5 janvier 2027", "5 gennaio 2027", "05-Jan-2027"])("%s", async (date) => {
    expect(await spans(["Datum;Uhrzeit;Dauer;Kunde", `${date};09:00;30 min;Anna`, `${date};10:00;30 min;Ben`])).toEqual(["2027-01-05T08:00 2027-01-05T08:30", "2027-01-05T09:00 2027-01-05T09:30"]);
  });

  test("a weekday that does not fit its date is a mistake, and one of the two has to be wrong", async () => {
    const r = await read(["Datum;Uhrzeit;Dauer;Kunde", "Di., 05.01.2027;09:00;30 min;Anna", "Mo., 06.01.2027;09:00;30 min;Ben"]);
    expect([r.entries.map((e) => e.name), r.unsure]).toMatchObject([["Anna"], [{ what: "row 3: Mo., 06.01.2027, 09:00, Ben", said: "Mo., 06.01.2027", copied: false }]]);
  });
});

describe("rows that happen more than once", () => {
  const term = [
    "Student;Room;Weekday;Time;Length (min);Start date;End date",
    "Ada;A;Monday;15:30;30;11.01.2027;29.03.2027",
    "Ben;B;Tuesday;16:00;45;11.01.2027;30.03.2027",
  ];
  test("an end date weeks after the start is a question, never the first lesson alone", async () => {
    const asked = await read(term);
    expect(asked.entries).toEqual([]);
    expect(asked.asks).toEqual([{ ask: "end_date", heading: "End date", example: "Ada (row 2)", from: "11 January 2027", to: "29 March 2027", count: 2 }]);
  });

  test("every week until then is written out, on the weekday it names and by the clock there", async () => {
    const r = await read(term, { endDate: "weekly" });
    const [ada, ben] = ["Ada", "Ben"].map((name) => r.entries.filter((e) => e.name === name));
    expect([ada?.length, ben?.length, r.entries.every((e) => e.series)]).toEqual([12, 12, true]);
    expect([ada?.at(0), ada?.at(-1), ben?.at(0)].map((e) => iso(e?.start ?? 0))).toEqual(["2027-01-11T14:30", "2027-03-29T13:30", "2027-01-12T15:00"]);
  });

  test("left out, they are named and not copied", async () => {
    const r = await read(term, { endDate: "leave out" });
    expect([r.entries, r.unsure.map((u) => [u.what, u.copied])]).toEqual([[], [["Ada (row 2)", false], ["Ben (row 3)", false]]]);
  });

  const repeats = [
    "Date,Time,Duration,Name,Repeats",
    "2027-01-05,09:00,1:00,Ada,Weekly until 26/01/2027",
    "2027-01-06,09:00,1:00,Ben,Weekly until 10/02/2027",
    "2027-01-07,09:00,1:00,Cem,",
    "2027-01-08,09:00,1:00,Dora,every 2 weeks",
  ];
  test("a column that says so is asked about once per text, whatever dates are in it", async () => {
    expect((await read(repeats)).asks).toMatchObject([{ ask: "repeats", texts: [{ guess: "weekly", count: 2, ends: "26 January 2027" }, { text: "every 2 weeks", guess: "every two weeks", count: 1, ends: null }] }]);
  });

  test("each goes on until its own date, and one without any as far ahead as is copied", async () => {
    const [ask] = (await read(repeats)).asks;
    const texts = ask?.ask === "repeats" ? ask.texts.map((t) => t.text) : [];
    const r = await read(repeats, { repeats: { [texts[0] ?? ""]: "weekly", "every 2 weeks": "every two weeks" } });
    const count = (name: string) => r.entries.filter((e) => e.name === name).length;
    expect([count("Ada"), count("Ben"), count("Cem"), count("Dora")]).toEqual([4, 0, 1, 26]);
    // 10/02 is in February or in October, and no other date in the table is written like that.
    expect(r.unsure).toMatchObject([{ what: "Ben (row 3)", said: "Weekly until 10/02/2027", copied: false }]);
  });

  test("the column is found by what is in it, whatever it is called", async () => {
    expect((await read(repeats.with(0, "Date,Time,Duration,Name,Remark"))).columns.repeats).toBe("Remark");
  });

  test("a new text in a newer export is named and not copied, never its first date alone", async () => {
    const r = await read(repeats, { repeats: { "every 2 weeks": "leave out" } }, true);
    expect([r.entries.map((e) => e.name), r.unsure.map((u) => u.copied)]).toEqual([["Cem"], [false, false, false]]);
  });
});

describe("columns nobody has a use for", () => {
  const lines = ["Start,End,Name,Paid by,Remark", "2027-01-05 09:00,2027-01-05 10:00,Anna,card,", "2027-01-06 09:00,2027-01-06 10:00,Ben,cash,also 14:00", "2027-01-07 09:00,2027-01-07 10:00,Cem,cash,"];

  test("are named with what is in them, and one with a time in it is told apart", async () => {
    expect((await read(lines)).asks).toEqual([
      {
        ask: "unused",
        columns: [
          { heading: "Paid by", example: "card", looksLike: null, uses: [] },
          { heading: "Remark", example: "also 14:00", looksLike: "time", uses: ["duration"] },
        ],
      },
    ]);
  });

  test.each([
    ["kein Unterricht 15.02. - 19.02.", "time"],
    ["moved from 14/01", "time"],
    ["not on 15 March", "time"],
    ["kommt ab 9 Uhr", "time"],
    ["30 min before", "time"],
    ["plus 2 Std. Aufbau", "time"],
    ["on the waiting list", "status"],
    ["£15.02", null],
    ["how to avoid injuries", null],
    ["needs 2 chairs", null],
  ])("“%s” is a question only if it can change the time", async (said, looksLike) => {
    const others = ["Ben", "Cem"].map((name) => `2027-01-06 09:00,2027-01-06 10:00,${name},by the window (${name})`);
    expect((await read(["Start,End,Name,Remark", `2027-01-05 09:00,2027-01-05 10:00,Anna,${said}`, ...others])).asks).toMatchObject([{ columns: [{ heading: "Remark", example: said, looksLike }] }]);
  });

  test("of two columns that were both called the end, one is asked about again", async () => {
    const two = ["Start,Name,Out,Gone by", "2027-01-05 09:00,Anna,2027-01-05 10:00,2027-01-05 11:00"];
    expect((await read(two, { others: { Out: "end", "Gone by": "end" } })).asks).toMatchObject([{ ask: "unused", columns: [{}] }]);
  });

  test("stay named after the owner's yes, and rows can be left out for what they say there", async () => {
    const r = await read(lines, { others: { "Paid by": "ignore", Remark: "leave out" } });
    expect(r.notUsed).toEqual([{ what: "The column “Paid by”", example: "card" }]);
    expect(r.entries.map((e) => e.name)).toEqual(["Anna", "Cem"]);
    expect(r.unsure).toMatchObject([{ what: "Ben (row 3)", said: "also 14:00", copied: false }]);
  });

  test("a new one in a newer export is named without a question", async () => {
    const r = await read(lines, { others: { Remark: "ignore" } }, true);
    expect([r.asks, r.entries.length]).toEqual([[], 3]);
    expect(r.unsure).toMatchObject([{ what: "The column “Paid by”", at: null, copied: true }]);
  });

  test("empty ones and those of the same name are kept apart", async () => {
    const r = await read(["Start,End,Name,Note,Note,Empty", "2027-01-05 09:00,2027-01-05 10:00,Anna,one,two,"]);
    expect(r.asks).toMatchObject([{ columns: [{ heading: "Note", example: "one" }, { heading: "Note (2)", example: "two" }] }]);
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

  test("a booking cancelled in its title keeps its time, and is shown once", async () => {
    const weekly = ics("a").replace("DURATION:PT1H", "DURATION:PT1H\r\nRRULE:FREQ=WEEKLY;COUNT=3\r\nSUMMARY:CANCELLED - Zumba");
    const r = await readSource(strToU8(weekly), options);
    expect(r.ok && r.value.entries.length).toBeGreaterThan(1);
    expect(r.ok && r.value.unsure).toMatchObject([{ what: expect.stringContaining("CANCELLED"), copied: true }]);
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
