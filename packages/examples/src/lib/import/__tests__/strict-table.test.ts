import { describe, expect, test } from "bun:test";
import { readGiven, readTable, type GivenTable } from "../strict-table";
import { TABLE_COLUMNS, tableTemplate } from "../table-form";

const BERLIN = { zone: "Europe/Berlin", now: Date.parse("2027-01-01T00:00:00Z") };
const HEAD = "start,end,room,name";
const utc = (ms: number) => new Date(ms).toISOString().slice(0, 16);

const table = (...lines: string[]) => readTable(lines.join("\n"), BERLIN);
const entriesOf = (...lines: string[]) => {
  const read = table(...lines);
  if (!read.ok) throw new Error(read.error);
  return read.value.entries;
};
const errorOf = (read: { ok: true } | { ok: false; error: string }) => (read.ok ? "" : read.error);

describe("a row that fits", () => {
  test("is read as it stands, in the owner's clock or with its offset", () => {
    const [plain, precise, offset, zulu] = entriesOf(
      HEAD,
      "2027-01-05 08:00,2027-01-05 09:30,Court 1,Anna",
      "2027-01-05T08:00:00,2027-01-05 09:30:00,Court 1,Ben",
      "2027-01-05 08:00+00:00,2027-01-05T09:30-05:00,Court 1,Cem",
      "2027-07-05 08:00Z,2027-07-05 09:30Z,Court 1,Dana"
    );
    expect([plain, precise, offset, zulu].map((e) => e && [utc(e.start), utc(e.end)])).toEqual([
      ["2027-01-05T07:00", "2027-01-05T08:30"],
      ["2027-01-05T07:00", "2027-01-05T08:30"],
      ["2027-01-05T08:00", "2027-01-05T14:30"],
      ["2027-07-05T08:00", "2027-07-05T09:30"],
    ]);
  });

  test("ends on the next date where it goes on after midnight", () => {
    const [late] = entriesOf(HEAD, "2027-01-05 22:30,2027-01-06 00:15,Court 1,Anna");
    expect(late && late.end - late.start).toBe(105 * 60_000);
  });

  test("has its extras, in any order of columns", () => {
    expect(entriesOf("name;people;note;email;room;end;start", "Anna;4;Own racket;anna@example.com;Court 1;2027-01-05 09:00;2027-01-05 08:00")).toMatchObject([
      { name: "Anna", people: 4, title: "Own racket", email: "anna@example.com", labels: { room: ["Court 1"] } },
    ]);
  });

  test("twice is two bookings, and each keeps its id when the table is read again", () => {
    const row = "2027-01-05 08:00,2027-01-05 09:00,Court 1,Anna";
    const uids = entriesOf(HEAD, row, row).map((e) => e.uid);
    expect(new Set(uids).size).toBe(2);
    expect(entriesOf(HEAD, "2027-01-04 08:00,2027-01-04 09:00,Court 1,New", row, row).map((e) => e.uid).slice(1)).toEqual(uids);
  });

  test("that is over already is named", () => {
    const read = table(HEAD, "2026-12-05 08:00,2026-12-05 09:00,Court 1,Anna");
    expect(read.ok && read.value.leftOut.over).toMatchObject([{ what: "Anna" }]);
  });
});

describe("a row that doesn't fit stops all of it and is named", () => {
  const good = "2027-01-05 08:00,2027-01-05 09:00,Court 1,Anna";
  test.each([
    ["05.01.2027 08:00", "2027-01-05 09:00"],
    ["2027-01-05 8:00", "2027-01-05 09:00"],
    ["2027-01-05 08:00 AM", "2027-01-05 09:00"],
    ["2027-01-05", "2027-01-05 09:00"],
    ["2027-02-30 08:00", "2027-02-30 09:00"],
    ["2027-01-05 08:00", "09:00"],
    ["2027-01-05 08:00", "60"],
    ["2027-01-05 08:00", "1 h"],
    ["2027-01-05 08:00", "2027-01-05 24:00"],
    ["2027-01-05 08:00", "2027-01-05 09:00[Europe/Berlin]"],
  ])("%s to %s is not how times are written", (start, end) => {
    expect(errorOf(table(HEAD, good, `${start},${end},Court 1,Ben`))).toMatch(/^Nothing was copied, because 1 row doesn’t fit\.\nRow 3: (start|end) is not written like 2027-01-05 08:00\. It says “/);
  });

  test.each([
    ["2027-01-05 08:00,,Court 1,Ben", "end is missing"],
    ["2027-01-05 08:00,2027-01-05 08:00,Court 1,Ben", "end is not after start"],
    ["2027-01-05 22:00,2027-01-05 01:00,Court 1,Ben", "ends on the next date"],
    ["2027-01-05 08:00,2028-02-05 08:00,Court 1,Ben", "longer than a year"],
    ["2037-01-05 08:00,2037-01-05 09:00,Court 1,Ben", "more than 5 years ahead"],
    ["2027-01-05 08:00,2027-01-05 09:00,,Ben", "room is missing"],
    ['2027-01-05 08:00,2027-01-05 09:00,"Court 1, Court 2",Ben', "one row for each"],
    ["2027-01-05 08:00,2027-01-05 09:00,Courts 1-3,Ben", "one row for each"],
    ["2027-01-05 08:00,2027-01-05 09:00,any,Ben", "one room"],
    ["2027-01-05 08:00,2027-01-05 09:00,Court 1,", "name is missing"],
    // The hour that the clocks skip in March, and the one that is there twice in October.
    ["2027-03-28 02:30,2027-03-28 04:00,Court 1,Ben", "write it with an offset"],
    ["2027-10-31 02:30,2027-10-31 04:00,Court 1,Ben", "write it with an offset"],
  ])("%s", (row, why) => {
    const error = errorOf(table(HEAD, good, row));
    expect(error).toContain("Row 3: ");
    expect(error).toContain(why);
  });

  test("all of them at once, each kind with its rows and an example", () => {
    expect(errorOf(table(`${HEAD},email,people`, `${good},,`, ...Array.from({ length: 25 }, () => "2027-01-05 08:00,2,Court 1,Ben,,"), "", `${good},nobody,two`))).toBe(
      ["Nothing was copied, because 26 rows don’t fit.", "Rows 3 to 27: end is not written like 2027-01-05 08:00. Row 3 says “2”.", "Row 29: email is not an email address. It says “nobody”.", "Row 29: people is not a number. It says “two”."].join("\n")
    );
  });

  test("a cell beside the headings, and a quotation mark that is never closed", () => {
    expect(errorOf(table(HEAD, `${good},NEW: 10:15!`))).toContain("NEW: 10:15!");
    expect(errorOf(table(HEAD, '2027-01-05 08:00,2027-01-05 09:00,"Court 1,Anna', good))).toContain("quotation mark");
  });
});

describe("the headings", () => {
  test("have to be ours, and every other one is named", () => {
    const error = errorOf(table("Start,end,room,Einheiten à 45 Min", "x,y,z,2"));
    for (const said of ["Not there: start, name.", "“Start”", "“Einheiten à 45 Min”", "assistant"]) expect(error).toContain(said);
    expect(errorOf(table("start,end,room,name,name", "a,b,c,d,e"))).toContain("There twice: name");
  });

  test("of the empty table are those, and its rows fit", () => {
    const read = readTable(`\ufeff${tableTemplate()}`, BERLIN);
    expect(read.ok && read.value.entries).toHaveLength(2);
    expect(tableTemplate().split("\r\n")[0]).toBe(TABLE_COLUMNS.join(","));
  });

  test("alone are no table", () => {
    expect(errorOf(table(HEAD))).toContain("no bookings");
  });
});

describe("a table that an assistant has read", () => {
  const row = (day: number, more: Partial<GivenTable["rows"][number]> = {}) => ({ start: `2027-01-${String(day).padStart(2, "0")} 08:00`, end: `2027-01-${String(day).padStart(2, "0")} 09:00`, name: "Anna", fromRows: [day], ...more });
  const given = (rows: GivenTable["rows"], notCopied: GivenTable["notCopied"], total: number) => readGiven({ rows, notCopied, total }, BERLIN);
  const left = (n: number, more: Partial<GivenTable["notCopied"][number]> = {}) => ({ row: n, text: "Ben, 2", why: "has a length without a unit", ...more });

  test("accounts for each old row: a weekly one is many bookings, and what is left out is the owner's to see", () => {
    const read = given([row(5, { fromRows: [1] }), row(12, { fromRows: [1] }), row(6, { fromRows: [2, 4] })], [left(3)], 4);
    expect(read.ok && read.value.entries).toHaveLength(3);
    expect(read.ok && read.value.unsure.filter((u) => !u.copied)).toEqual([{ what: "Row 3: Ben, 2", at: null, problem: "has a length without a unit", said: null, copied: false, room: null, row: 3 }]);
    expect(read.ok && read.value.oldRows).toEqual({ total: 4, copied: 3, bookings: 3 });
  });

  test("names a booking that stands for several old rows, and copies it", () => {
    const all = Array.from({ length: 300 }, (_, i) => i + 1);
    const read = given([row(5, { fromRows: all })], [], 300);
    expect(read.ok && read.value.oldRows).toEqual({ total: 300, copied: 300, bookings: 1 });
    expect(read.ok && read.value.unsure.map((u) => [u.what, u.problem, u.copied])).toEqual([["Anna, for 300 old rows: 1 to 300", "is one booking for several rows of the old table", true]]);
  });

  test("is refused where a row is left out without saying what it says or why", () => {
    for (const blank of ["", "  ", "\u200b"]) {
      expect(errorOf(given([row(5, { fromRows: [1] })], [left(2, { why: blank })], 2))).toContain("2");
      expect(errorOf(given([row(5, { fromRows: [1] })], [left(2, { text: blank })], 2))).toContain("2");
    }
  });

  test("is refused with the numbers of the rows nothing is said about", () => {
    expect(errorOf(given([row(5, { fromRows: [1] }), row(6, { fromRows: [4] })], [left(2)], 9))).toBe(
      "Nothing was copied.\nNothing is said about 6 old rows: 3, 5 to 9. Read them again. Each belongs in from_rows of its bookings or in not_copied."
    );
    expect(errorOf(given([row(5, { fromRows: [1] })], [], 2))).toContain("Nothing is said about old row 2. Read it again.");
  });

  test("is refused where the count is right and a row is not", () => {
    const error = errorOf(given([row(5, { fromRows: [1] }), row(6, { fromRows: [3] }), row(7, { fromRows: [4] })], [], 3));
    for (const said of ["old row 2.", "there is no old row 4."]) expect(error).toContain(said);
  });

  test("a row on both sides has to say what of it is copied, and its owner reads that", () => {
    expect(errorOf(given([row(5, { fromRows: [1] })], [left(1)], 1))).toContain("at once: 1. Take each out of one of the two, or say in partly_copied");
    const read = given([row(5, { fromRows: [1] })], [left(1, { partly: "the lesson on 5 January is copied" })], 1);
    expect(read.ok && read.value.unsure).toMatchObject([{ said: "the lesson on 5 January is copied", copied: false }]);
  });

  test("with a hundred thousand rows missing is refused in a few lines", () => {
    const every = errorOf(given([row(5, { fromRows: Array.from({ length: 1_000 }, (_, i) => i * 100 + 1) })], [], 100_000));
    expect(every).toContain("99,000 old rows: 2 to 100, 102 to 200");
    expect(every.length).toBeLessThan(5_000);
  });

  test("is as strict about its rows as a file is", () => {
    expect(errorOf(given([row(5, { fromRows: [1] }), row(6, { fromRows: [2], end: "45 min" })], [], 2))).toContain("Row 2: end is not written like");
  });
});
