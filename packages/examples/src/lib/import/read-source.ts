import { unzipSync } from "fflate";
import { SETTINGS_FILE, isSettingsFile, readSettings, type OwnCalendar } from "../formats/settings-file";
import { readOwn } from "./own-export";
import { readIcs } from "./read-ics";
import { MAX_ENTRIES, TOO_MANY, nameOf, type FreeEntry, type Read, type Reading, type SourceEntry, type Unsure, type Window } from "./source";
import { readGiven, readTable, type GivenTable } from "./strict-table";
import { takeTurns } from "./turns";

// Whatever the owner has: an .ics file, a .zip with several, as Google Calendar hands out one for each
// calendar, or a table in the one form there is. What a file is comes from its content. Names are
// often wrong.

/** Eight thousand bookings with everything about them are about 4 MB. */
export const MAX_SOURCE_BYTES = 8_000_000;
const MAX_UNPACKED_BYTES = 24_000_000;
const MAX_FILES = 100;

export const TOO_BIG = `That file is larger than ${MAX_SOURCE_BYTES / 1_000_000} MB. Export a shorter period, or one calendar at a time.`;
const WEB_PAGE = "That is a web page and not a calendar. In Google Calendar, copy the “Secret address in iCal format” from the calendar's settings. In Outlook, publish the calendar and copy the ICS link.";
const EXCEL = "We can’t read an Excel file. Give it to your assistant as it is, or copy your bookings into the empty table and save that as CSV.";
const DAMAGED = "That .zip file is damaged. Export it again.";
const EMPTY_ZIP = "There is no calendar (.ics) in that .zip file.";

export type GuessedReading = Reading & { readonly kind: "calendar" | "table" };
/** What lib/export wrote. It says everything itself. */
export type OwnReading = Reading & { readonly kind: "ours"; readonly calendars: readonly OwnCalendar[] };
export type SourceReading = GuessedReading | OwnReading;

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

export const isCalendarFile = (text: string): boolean => text.trimStart().slice(0, 15).toUpperCase() === "BEGIN:VCALENDAR";

interface Files {
  /** Named without folder and ending. */
  readonly calendars: readonly { readonly name: string | null; readonly text: string }[];
  /** What else is in the .zip. */
  readonly others: readonly string[];
  /** The one file that says everything, where lib/export wrote the .zip. */
  readonly settings: string | null;
}

const baseName = (path: string): string => path.split("/").at(-1) ?? path;

function unpack(bytes: Uint8Array): Read<Files> {
  const seen = { bytes: 0, files: 0, excel: false, others: [] as string[] };
  // What a computer puts in by itself.
  const isNothing = (name: string) => name.endsWith("/") || name.startsWith("__MACOSX/") || baseName(name).startsWith(".");
  try {
    const files = unzipSync(bytes, {
      filter: ({ name, originalSize }) => {
        if (name === "xl/workbook.xml") seen.excel = true;
        if (isNothing(name)) return false;
        if (!name.toLowerCase().endsWith(".ics") && baseName(name) !== SETTINGS_FILE) {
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
    const read = Object.entries(files).map(([path, content]) => ({ name: baseName(path), text: decode(content) }));
    // Everything else in it says the same once more.
    const settings = read.find((f) => f.name === SETTINGS_FILE)?.text ?? null;
    if (settings !== null) return { ok: true, value: { calendars: [], others: [], settings } };
    const calendars = read.filter((f) => isCalendarFile(f.text)).map(({ name, text }) => ({ name: name.slice(0, name.lastIndexOf(".")), text }));
    const others = [...seen.others, ...read.filter((f) => !isCalendarFile(f.text)).map((f) => f.name)];
    return calendars.length > 0 ? { ok: true, value: { calendars, others, settings } } : { ok: false, error: EMPTY_ZIP };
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
}

/** What says that a booking is off, or may be. */
const MAYBE_OFF = ["cancel", "stornier", "abgesagt", "annul", "declin", "abgelehnt", "delet", "gelöscht", "reject", "void", "verschoben", "postponed", "rescheduled", "warteliste", "waitlist", "waiting list"];
/** At the start of a word: "avoid" has nothing to do with "void". */
const mayBeOff = (text: string): boolean => {
  const small = [...text.toLowerCase()].map((c) => (c.toUpperCase() === c && (c < "0" || c > "9") ? " " : c)).join("");
  return MAYBE_OFF.some((word) => ` ${small}`.includes(` ${word}`));
};

/** Many people cancel a booking by writing it into its title. Its time stays taken, and its owner is told. */
function offByTitle(entries: readonly SourceEntry[], now: number): Unsure[] {
  const next = new Map<string, SourceEntry>();
  for (const e of entries) {
    const known = next.get(e.uid);
    if (e.end > now && mayBeOff(`${e.title ?? ""} ${e.name ?? ""}`) && (!known || e.start < known.start)) next.set(e.uid, e);
  }
  return [...next.values()].map((e) => ({
    what: nameOf(e),
    at: { start: e.start, end: e.end, wholeDay: e.wholeDay },
    problem: "says that it may be off, and its time stays taken",
    said: e.title === nameOf(e) ? null : e.title,
    copied: true,
    room: (e.labels.room ?? e.labels.place)?.join(", ") ?? null,
  }));
}

async function readOurs(text: string, now: number): Promise<Read<SourceReading>> {
  const settings = await readSettings(text, takeTurns());
  return settings.ok ? readOwn(settings.value, now) : settings;
}

const asTable = (read: Read<Reading>, now: number): Read<SourceReading> =>
  read.ok ? { ok: true, value: { kind: "table", ...read.value, unsure: [...read.value.unsure, ...offByTitle(read.value.entries, now)] } } : read;

/** A table that an assistant has written out. */
export const readGivenTable = (given: GivenTable, { window: { now }, zone, fallback }: ReadOptions): Read<SourceReading> => asTable(readGiven(given, { zone: zone ?? fallback, now }), now);

export async function readSource(bytes: Uint8Array, options: ReadOptions): Promise<Read<SourceReading>> {
  if (bytes.length > MAX_SOURCE_BYTES) return { ok: false, error: TOO_BIG };
  const { now } = options.window;
  const text = starts(bytes, 0x50, 0x4b) ? null : decode(bytes);
  if (text !== null && !isCalendarFile(text)) {
    if (text.trim() === "") return { ok: false, error: "That file is empty." };
    if (text.trimStart().startsWith("<")) return { ok: false, error: WEB_PAGE };
    if (isSettingsFile(text)) return readOurs(text, now);
    return asTable(readTable(text, { zone: options.zone ?? options.fallback, now }), now);
  }
  const unpacked: Read<Files> = text === null ? unpack(bytes) : { ok: true, value: { calendars: [{ name: null, text }], others: [], settings: null } };
  if (!unpacked.ok) return unpacked;
  if (unpacked.value.settings !== null) return readOurs(unpacked.value.settings, now);

  const readings: Reading[] = [];
  for (const calendar of unpacked.value.calendars) {
    const read = await readIcs(calendar.text, { ...options, calendarName: calendar.name });
    if (!read.ok) return read;
    readings.push(read.value);
  }
  const entries = readings.flatMap((r) => r.entries);
  const free = eachOnce(readings.flatMap((r) => r.free));
  if (entries.length + free.reduce((n, f) => n + f.days.length, 0) > MAX_ENTRIES) return { ok: false, error: TOO_MANY };
  const others = unpacked.value.others.map((name): Unsure => ({ what: `The file “${name.slice(0, 60)}”`, at: null, problem: "is no calendar", said: null, copied: false, room: null }));
  return {
    ok: true,
    value: {
      kind: "calendar",
      entries: toldApart(entries),
      free,
      leftOut: { cancelled: readings.flatMap((r) => r.leftOut.cancelled), over: [] },
      unsure: [...readings.flatMap((r) => r.unsure), ...offByTitle(entries, now), ...others],
      notUsed: readings.flatMap((r) => r.notUsed),
      unknownZones: [...new Set(readings.flatMap((r) => r.unknownZones))],
      zone: readings.map((r) => r.zone).find((z) => z !== null) ?? null,
      name: readings.length === 1 ? (readings[0]?.name ?? null) : null,
    },
  };
}

/** Two that say exactly the same are one question to their owner, and closing one closes the same days. */
const eachOnce = (free: readonly FreeEntry[]): FreeEntry[] => [...new Map(free.map((f) => [f.id, f])).values()];

/** The same UID at the same time is one booking that two calendars show, unless it is for somebody else or somewhere else: then they are two. */
function toldApart(entries: readonly SourceEntry[]): SourceEntry[] {
  const said = (e: SourceEntry) => JSON.stringify([nameOf(e), e.email, e.labels.room, e.labels.place]);
  const time = (e: SourceEntry) => JSON.stringify([e.uid, e.start, e.end]);
  const same = Map.groupBy(entries, time);
  return entries.map((e) => (new Set(same.get(time(e))?.map(said)).size > 1 ? { ...e, uid: JSON.stringify([e.uid, said(e)]) } : e));
}
