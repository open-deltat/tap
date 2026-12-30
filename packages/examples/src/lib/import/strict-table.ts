import Papa from "papaparse";
import { z } from "zod";
import { collapseDisplayText } from "../display-text";
import { namesOneRoom } from "./rooms";
import { FURTHEST_MS, FURTHEST_YEARS, MAX_ENTRIES, MAX_ENTRY_MS, TOO_MANY, Temporal, nameOf, type OldRows, type Read, type Reading, type SourceEntry, type Unsure } from "./source";
import { REQUIRED_COLUMNS, TABLE_COLUMNS, TIME_EXAMPLE, type TableColumn } from "./table-form";

// Reads the one form of table there is (table-form.ts), from a file or from an assistant. One row that
// doesn't fit stops all of it, and every such row is named: a table that is copied halfway looks copied.

export interface TableOptions {
  /** The clock of times without an offset. */
  readonly zone: string;
  readonly now: number;
}
interface Row {
  /** As a spreadsheet counts them, or as they were given. */
  readonly number: number;
  readonly cells: Readonly<Partial<Record<TableColumn, string>>>;
}
interface Fault {
  readonly row: number;
  readonly why: string;
  readonly said: string;
}

const isTime = (text: string): boolean => {
  try {
    const time = Temporal.PlainDateTime.from(text);
    // Temporal reads more ways to write a time than one. Only the one that comes out the same is meant here.
    return [time.toString({ smallestUnit: "minute" }), time.toString({ smallestUnit: "second" })].includes(text);
  } catch {
    return false;
  }
};
/** 2027-01-05 08:00, with a T in the middle or with an offset behind it if you like. */
function instantIn(text: string, zone: string): number | "unreadable" | "clock change" {
  const iso = text.replace(" ", "T");
  const sign = Math.max(iso.lastIndexOf("+"), iso.lastIndexOf("-"), iso.lastIndexOf("Z"));
  const hasOffset = sign > iso.indexOf("T");
  if (!isTime(hasOffset ? iso.slice(0, sign) : iso) || (hasOffset && iso.length - sign > "+01:00".length)) return "unreadable";
  try {
    return hasOffset ? Temporal.Instant.from(iso).epochMilliseconds : Temporal.PlainDateTime.from(iso).toZonedDateTime(zone, { disambiguation: "reject" }).epochMilliseconds;
  } catch {
    return hasOffset ? "unreadable" : "clock change";
  }
}

/** Nobody reads more than this many in a row, and there can be tens of thousands. */
const MOST_SAID = 200;
/** "2 to 9, 12" */
function sayRows(rows: readonly number[]): string {
  const runs = rows.reduce<{ from: number; to: number }[]>((all, row) => {
    const last = all.at(-1);
    if (last?.to === row - 1) last.to = row;
    else all.push({ from: row, to: row });
    return all;
  }, []);
  const said = runs.slice(0, MOST_SAID).map(({ from, to }) => (from === to ? `${from}` : to === from + 1 ? `${from}, ${to}` : `${from} to ${to}`));
  return `${said.join(", ")}${runs.length > MOST_SAID ? " and more" : ""}`;
}
const SAID = 60;
const quoted = (text: string): string => `“${text.length > SAID ? `${text.slice(0, SAID)}…` : text}”`;

/** Every row that doesn't fit, by what is wrong with it. */
function refusal(faults: readonly Fault[]): string {
  const rows = new Set(faults.map((f) => f.row)).size;
  const lines = [...Map.groupBy(faults, (f) => f.why)].map(([why, all]) => {
    const example = all.find((f) => f.said !== "");
    return `Row${all.length === 1 ? "" : "s"} ${sayRows(all.map((f) => f.row))}: ${why}.${example ? ` ${all.length === 1 ? "It" : `Row ${example.row}`} says ${quoted(example.said)}.` : ""}`;
  });
  return [`Nothing was copied, because ${rows.toLocaleString("en")} ${rows === 1 ? "row doesn’t" : "rows don’t"} fit.`, ...lines].join("\n");
}

const Email = z.email();
const isPeople = (text: string): boolean => [...text].every((c) => c >= "0" && c <= "9") && Number(text) >= 1 && Number(text) <= 10_000;

function readRows(rows: readonly Row[], { zone, now }: TableOptions): Read<Reading> {
  if (rows.length === 0) return { ok: false, error: "There are no bookings in that table." };
  if (rows.length > MAX_ENTRIES) return { ok: false, error: TOO_MANY };
  const faults: Fault[] = [];
  const hasRooms = rows.some((r) => (r.cells.room ?? "") !== "");
  const times = new Map<string, number>();
  const read = rows.map(({ number, cells }) => {
    const wrong = (why: string, said = "") => faults.push({ row: number, why, said });
    const at = (["start", "end"] as const).map((column) => {
      const text = cells[column] ?? "";
      const time = text === "" ? "missing" : instantIn(text, zone);
      if (typeof time === "number") return time;
      if (time === "missing") wrong(`${column} is missing`);
      else if (time === "unreadable") wrong(`${column} is not written like ${TIME_EXAMPLE}`, text);
      else wrong(`${column} is in the hour that the clock skips or repeats that night, so write it with an offset, like 2027-10-31 02:30+01:00`, text);
      return null;
    });
    const [start = null, end = null] = at;
    if (start !== null && end !== null) {
      const said = `${cells.start} to ${cells.end}`;
      if (end <= start) wrong("end is not after start. A booking that goes on after midnight ends on the next date", said);
      else if (end - start > MAX_ENTRY_MS) wrong("it lasts longer than a year", said);
      else if (end > now + FURTHEST_MS) wrong(`it is more than ${FURTHEST_YEARS} years ahead`, said);
    }
    const [room, name, email, people] = [cells.room ?? "", cells.name ?? "", cells.email ?? "", cells.people ?? ""];
    if (room === "" && hasRooms) wrong("room is missing, and other rows have one");
    if (room !== "" && !namesOneRoom(room)) wrong("room has to be the name of one room. For a booking of several, write one row for each. If it is one, leave out commas, slashes and words such as “and” or “all”", room);
    if (name === "") wrong("name is missing. For time without a customer write what it is, such as Break");
    if (email !== "" && !Email.safeParse(email).success) wrong("email is not an email address", email);
    if (people !== "" && !isPeople(people)) wrong("people is not a number", people);
    if (start === null || end === null) return null;
    // Without a number of its own, a booking is known by what its row says. The same again is one more booking.
    const same = JSON.stringify([start, end, room, name, email]);
    const nth = (times.get(same) ?? 0) + 1;
    times.set(same, nth);
    return {
      uid: nth === 1 ? same : `${same} ${nth}`,
      start,
      end,
      wholeDay: false,
      series: false,
      unconfirmed: false,
      title: cells.note || null,
      name,
      email: email || null,
      phone: null,
      people: people === "" ? null : Number(people),
      labels: room === "" ? {} : { room: [room] },
    } satisfies SourceEntry;
  });
  if (faults.length > 0) return { ok: false, error: refusal(faults) };
  const entries = read.filter((e) => e !== null);
  return {
    ok: true,
    value: {
      entries,
      free: [],
      leftOut: { cancelled: [], over: entries.filter((e) => e.end <= now).map((e) => ({ what: e.name, at: { start: e.start, end: e.end, wholeDay: false } })) },
      unsure: [],
      notUsed: [],
      unknownZones: [],
      zone: null,
      name: null,
    },
  };
}

const FORM = `${REQUIRED_COLUMNS.join(", ")}, and if you like ${TABLE_COLUMNS.slice(REQUIRED_COLUMNS.length).join(", ")}`;
const DELIMITERS = [",", ";", "\t"];
const isColumn = (heading: string): heading is TableColumn => TABLE_COLUMNS.some((c) => c === heading);

/** A .csv file. */
export function readTable(text: string, options: TableOptions): Read<Reading> {
  // None of the headings has one of these in it, so the first line says which it is.
  const [first = ""] = text.trimStart().split("\n", 1);
  const parsed = Papa.parse<string[]>(text, { delimiter: DELIMITERS.find((d) => first.includes(d)) ?? "," });
  const broken = parsed.errors.find((e) => e.type === "Quotes");
  if (broken) return { ok: false, error: `Nothing was copied, because a quotation mark in row ${(broken.row ?? 0) + 1} is never closed or stands in the wrong place.` };
  const lines = parsed.data.map((cells, i) => ({ number: i + 1, cells: cells.map(collapseDisplayText) })).filter(({ cells }) => cells.some((c) => c !== ""));
  const [head, ...rows] = lines;
  const headings = head?.cells ?? [];
  const named = headings.filter((h) => h !== "");
  const missing = REQUIRED_COLUMNS.filter((c) => !headings.includes(c));
  const strange = named.filter((h) => !isColumn(h));
  const twice = named.filter((h, i) => named.indexOf(h) !== i);
  if (missing.length + strange.length + twice.length > 0) {
    const what = [
      missing.length > 0 && `Not there: ${missing.join(", ")}.`,
      strange.length > 0 && `Not known: ${strange.slice(0, 10).map(quoted).join(", ")}${strange.length > 10 ? " and more" : ""}.`,
      twice.length > 0 && `There twice: ${[...new Set(twice)].join(", ")}.`,
    ].filter((w) => w !== false);
    return { ok: false, error: [`We only read a table whose first line has exactly these headings: ${FORM}.`, ...what, "Give your file to your assistant as it is, or use the empty table."].join("\n") };
  }
  const beside = rows.filter(({ cells }) => cells.some((c, i) => c !== "" && !headings[i]));
  if (beside.length > 0) return { ok: false, error: refusal(beside.map(({ number, cells }) => ({ row: number, why: "there is something in a column without a heading", said: cells.find((c, i) => c !== "" && !headings[i]) ?? "" }))) };
  return readRows(
    rows.map(({ number, cells }) => ({ number, cells: Object.fromEntries(headings.flatMap((h, i) => (isColumn(h) ? [[h, cells[i] ?? ""]] : []))) })),
    options
  );
}

/** What an assistant made of a table in any other form: the bookings, and every row it left behind. */
export interface GivenTable {
  /** `fromRows` are the old rows a booking was read from. */
  readonly rows: readonly (Readonly<Partial<Record<TableColumn, string>>> & { readonly fromRows: readonly number[] })[];
  /** `partly` says what of the row is among the bookings all the same. */
  readonly notCopied: readonly { readonly row: number; readonly text: string; readonly why: string; readonly partly?: string }[];
  /** How many rows the old table has. They are counted from 1. */
  readonly total: number;
}

/**
 * Whether every row of the old table is one of the bookings or named as left out. A count could come
 * out right with one row forgotten and another one there twice, so it is asked of each number.
 */
function unaccounted({ rows, notCopied, total }: GivenTable): string[] {
  const copied = new Set(rows.flatMap((r) => r.fromRows));
  const left = new Set(notCopied.map((n) => n.row));
  const inOrder = (numbers: Iterable<number>) => sayRows([...new Set(numbers)].sort((a, b) => a - b));
  const missing = Array.from({ length: total }, (_, i) => i + 1).filter((n) => !copied.has(n) && !left.has(n));
  const beyond = [...copied, ...left].filter((n) => n > total);
  // A space that nobody can see is no text either.
  const isBlank = (text: string) => collapseDisplayText(text) === "";
  const both = notCopied.filter((n) => copied.has(n.row) && isBlank(n.partly ?? "")).map((n) => n.row);
  const blank = notCopied.filter((n) => isBlank(n.text) || isBlank(n.why)).map((n) => n.row);
  return [
    blank.length > 0 && `Nothing is written in text or in why of old row ${inOrder(blank)} in not_copied. The person has to see what the row says and why it is left out.`,
    missing.length > 0 && `Nothing is said about ${missing.length === 1 ? "old row" : `${missing.length.toLocaleString("en")} old rows:`} ${inOrder(missing)}. Read ${missing.length === 1 ? "it" : "them"} again. Each belongs in from_rows of its bookings or in not_copied.`,
    beyond.length > 0 && `The old table has ${total.toLocaleString("en")} rows by rows_in_old_table, so there is no old row ${inOrder(beyond)}. Count again.`,
    both.length > 0 && `In from_rows and in not_copied at once: ${inOrder(both)}. Take each out of one of the two, or say in partly_copied what of it is among the bookings.`,
  ].filter((said) => said !== false);
}

export function readGiven(given: GivenTable, options: TableOptions): Read<Reading> {
  const unsaid = unaccounted(given);
  if (unsaid.length > 0) return { ok: false, error: ["Nothing was copied.", ...unsaid].join("\n") };
  const read = readRows(
    given.rows.map((cells, i) => ({ number: i + 1, cells: Object.fromEntries(TABLE_COLUMNS.map((c) => [c, collapseDisplayText(cells[c] ?? "")])) })),
    options
  );
  if (!read.ok) return { ok: false, error: `${read.error}\nThese numbers count the entries of rows as you passed them, from 1.` };
  const left = given.notCopied.map(({ row, text, why, partly = "" }): Unsure => ({ what: `Row ${row}: ${collapseDisplayText(text)}`, at: null, problem: collapseDisplayText(why), said: collapseDisplayText(partly) || null, copied: false, room: null, row }));
  // Two rows for one booking can be right. That three hundred are one is something its owner has to see.
  const several = read.value.entries.flatMap((entry, i): Unsure[] => {
    const from = [...new Set(given.rows[i]?.fromRows)].sort((a, b) => a - b);
    if (from.length < 2) return [];
    return [{ what: `${nameOf(entry)}, for ${from.length.toLocaleString("en")} old rows: ${sayRows(from)}`, at: entry, problem: "is one booking for several rows of the old table", said: null, copied: true, room: entry.labels.room?.join(", ") ?? null }];
  });
  const oldRows: OldRows = { total: given.total, copied: new Set(given.rows.flatMap((r) => r.fromRows)).size, bookings: given.rows.length };
  return { ok: true, value: { ...read.value, unsure: [...left, ...several], oldRows } };
}
