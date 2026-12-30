import { unzipSync } from "fflate";
import { readCsv, type CsvChoices, type CsvFile, type CsvReading } from "./read-csv";
import { readIcs } from "./read-ics";
import { mayBeGone } from "./status-words";
import { MAX_ENTRIES, TOO_MANY, nameOf, type Read, type Reading, type SourceEntry, type Unsure, type Window } from "./source";

// Whatever the owner has: an .ics file, a table, or a .zip with several of either, as Google Calendar
// hands out one .ics for each calendar. What a file is comes from its content. Names are often wrong.

/** Eight thousand bookings with everything about them are about 4 MB. */
export const MAX_SOURCE_BYTES = 8_000_000;
const MAX_UNPACKED_BYTES = 24_000_000;
const MAX_FILES = 100;

export const TOO_BIG = `That file is larger than ${MAX_SOURCE_BYTES / 1_000_000} MB. Export a shorter period, or one calendar at a time.`;
const WEB_PAGE = "That is a web page and not a calendar. In Google Calendar, copy the “Secret address in iCal format” from the calendar's settings. In Outlook, publish the calendar and copy the ICS link.";
const EXCEL = "That is an Excel file. Open it, save it as CSV, and give us that.";
const DAMAGED = "That .zip file is damaged. Export it again.";
const EMPTY_ZIP = "There is no calendar (.ics) or table (.csv) in that .zip file.";
const BOTH_KINDS = "That .zip file has calendars (.ics) and tables (.csv) in it. Give us them one at a time, so that no booking is there twice.";

export type SourceReading = ({ readonly kind: "calendar" } & Reading) | ({ readonly kind: "table" } & CsvReading);

const starts = (bytes: Uint8Array, ...signature: number[]) => signature.every((b, i) => bytes[i] === b);

/** Excel and Outlook still write files that are not UTF-8. */
function decode(bytes: Uint8Array): string {
  if (starts(bytes, 0xff, 0xfe)) return new TextDecoder("utf-16le").decode(bytes);
  if (starts(bytes, 0xfe, 0xff)) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

interface Files {
  /** Named without folder and ending. */
  readonly files: readonly CsvFile[];
  /** What else is in the .zip. */
  readonly others: readonly string[];
}

const baseName = (path: string): string => path.split("/").at(-1) ?? path;

function unpack(bytes: Uint8Array): Read<Files> {
  const seen = { bytes: 0, files: 0, excel: false, others: [] as string[] };
  const isWanted = (name: string) => [".ics", ".csv"].some((ending) => name.toLowerCase().endsWith(ending));
  // What a computer puts in by itself.
  const isNothing = (name: string) => name.endsWith("/") || name.startsWith("__MACOSX/") || baseName(name).startsWith(".");
  try {
    const files = unzipSync(bytes, {
      filter: ({ name, originalSize }) => {
        if (name === "xl/workbook.xml") seen.excel = true;
        if (isNothing(name)) return false;
        if (!isWanted(name)) {
          if (seen.others.length < MAX_FILES) seen.others.push(baseName(name));
          return false;
        }
        seen.bytes += originalSize;
        seen.files += 1;
        if (seen.bytes > MAX_UNPACKED_BYTES || seen.files > MAX_FILES) throw new RangeError();
        return true;
      },
    });
    if (seen.excel) return { ok: false, error: EXCEL };
    const read = Object.entries(files).map(([path, content]) => {
      const name = baseName(path);
      return { name: name.slice(0, name.lastIndexOf(".")), text: decode(content) };
    });
    return read.length > 0 ? { ok: true, value: { files: read, others: seen.others } } : { ok: false, error: EMPTY_ZIP };
  } catch (err) {
    return { ok: false, error: err instanceof RangeError ? TOO_BIG : DAMAGED };
  }
}

export interface ReadOptions {
  readonly window: Window;
  /** The clock the owner chose, for times written without one. */
  readonly zone: string | null;
  /** The clock to use when neither they nor the file say. */
  readonly fallback: string;
  /** What the file's own names of time zones mean, as the owner said. */
  readonly zoneNames?: Readonly<Record<string, string>>;
  readonly csv?: CsvChoices;
  /** A newer export of what was read before with these answers. */
  readonly again?: boolean;
}

/** Many people cancel a booking by writing it into its title. Its time stays taken, and its owner is told. */
function offByTitle(entries: readonly SourceEntry[], now: number): Unsure[] {
  const next = new Map<string, SourceEntry>();
  for (const e of entries) {
    const known = next.get(e.uid);
    if (e.end > now && mayBeGone(e.title ?? "") && (!known || e.start < known.start)) next.set(e.uid, e);
  }
  return [...next.values()].map((e) => ({
    what: e.title ?? "",
    at: { start: e.start, end: e.end, wholeDay: e.wholeDay },
    problem: "says in its title that it may be off, and its time stays taken",
    said: null,
    copied: true,
    room: (e.labels.room ?? e.labels.place)?.join(", ") ?? null,
  }));
}

export async function readSource(bytes: Uint8Array, options: ReadOptions): Promise<Read<SourceReading>> {
  if (bytes.length > MAX_SOURCE_BYTES) return { ok: false, error: TOO_BIG };
  const unpacked: Read<Files> = starts(bytes, 0x50, 0x4b) ? unpack(bytes) : { ok: true, value: { files: [{ name: null, text: decode(bytes) }], others: [] } };
  if (!unpacked.ok) return unpacked;
  const files = unpacked.value.files.filter((f) => f.text.trim() !== "");
  const unread = (name: string, problem: string): Unsure => ({ what: `The file “${name.slice(0, 60)}”`, at: null, problem, said: null, copied: false, room: null });
  const others = [
    ...unpacked.value.others.map((name) => unread(name, "is no calendar and no table")),
    ...unpacked.value.files.flatMap(({ name, text }) => (name !== null && text.trim() === "" ? [unread(name, "is empty")] : [])),
  ];
  const calendars = files.filter((f) => f.text.trimStart().slice(0, 15).toUpperCase() === "BEGIN:VCALENDAR");
  if (calendars.length === 0) {
    if (files.length === 0) return { ok: false, error: "That file is empty." };
    if (files.some((f) => f.text.trimStart().startsWith("<"))) return { ok: false, error: WEB_PAGE };
    const read = await readCsv(files, { window: options.window, zone: options.zone ?? options.fallback, choices: options.csv, again: options.again });
    return read.ok ? { ok: true, value: { kind: "table", ...read.value, unsure: [...read.value.unsure, ...offByTitle(read.value.entries, options.window.now), ...others] } } : read;
  }
  if (calendars.length < files.length) return { ok: false, error: BOTH_KINDS };

  const readings: Reading[] = [];
  for (const { name, text } of calendars) {
    const read = await readIcs(text, { window: options.window, zone: options.zone, fallback: options.fallback, zoneNames: options.zoneNames, calendarName: name });
    if (!read.ok) return read;
    readings.push(read.value);
  }
  const entries = readings.flatMap((r) => r.entries);
  if (entries.length > MAX_ENTRIES) return { ok: false, error: TOO_MANY };
  return {
    ok: true,
    value: {
      kind: "calendar",
      entries: toldApart(entries),
      leftOut: { cancelled: readings.flatMap((r) => r.leftOut.cancelled), free: readings.flatMap((r) => r.leftOut.free) },
      unsure: [...readings.flatMap((r) => r.unsure), ...offByTitle(entries, options.window.now), ...others],
      notUsed: readings.flatMap((r) => r.notUsed),
      unknownZones: [...new Set(readings.flatMap((r) => r.unknownZones))],
      zone: readings.map((r) => r.zone).find((z) => z !== null) ?? null,
      name: readings.length === 1 ? (readings[0]?.name ?? null) : null,
    },
  };
}

/** The same UID at the same time is one booking that two calendars show, unless it is for somebody else or somewhere else: then they are two. */
function toldApart(entries: readonly SourceEntry[]): SourceEntry[] {
  const said = (e: SourceEntry) => JSON.stringify([nameOf(e), e.email, e.labels.room, e.labels.place]);
  const time = (e: SourceEntry) => JSON.stringify([e.uid, e.start, e.end]);
  const same = Map.groupBy(entries, time);
  return entries.map((e) => (new Set(same.get(time(e))?.map(said)).size > 1 ? { ...e, uid: JSON.stringify([e.uid, said(e)]) } : e));
}
