import { unzipSync } from "fflate";
import { readCsv, type CsvChoices, type CsvReading } from "./read-csv";
import { readIcs } from "./read-ics";
import { MAX_ENTRIES, TOO_MANY, type Read, type Reading, type Window } from "./source";

// Whatever the owner has: an .ics file, a table, or the .zip Google Calendar hands out, with one
// .ics in it for each calendar. What it is comes from its content. Names of files are often wrong.

/** Eight thousand bookings with everything about them are about 4 MB. */
export const MAX_SOURCE_BYTES = 8_000_000;
const MAX_UNPACKED_BYTES = 24_000_000;
const MAX_FILES = 100;

export const TOO_BIG = `That file is larger than ${MAX_SOURCE_BYTES / 1_000_000} MB. Export a shorter period, or one calendar at a time.`;
const WEB_PAGE = "That is a web page and not a calendar. In Google Calendar, copy the “Secret address in iCal format” from the calendar's settings. In Outlook, publish the calendar and copy the ICS link.";
const EXCEL = "That is an Excel file. Open it, save it as CSV, and give us that.";
const DAMAGED = "That .zip file is damaged. Export it again.";
const EMPTY_ZIP = "There is no calendar (.ics) or table (.csv) in that .zip file.";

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

interface File {
  /** Without its folder and ending. */
  readonly name: string | null;
  readonly text: string;
}

function unpack(bytes: Uint8Array): Read<File[]> {
  const wanted = { bytes: 0, files: 0, excel: false };
  const isWanted = (name: string) => [".ics", ".csv"].some((ending) => name.toLowerCase().endsWith(ending)) && !name.startsWith("__MACOSX/");
  try {
    const files = unzipSync(bytes, {
      filter: ({ name, originalSize }) => {
        if (name === "xl/workbook.xml") wanted.excel = true;
        if (!isWanted(name)) return false;
        wanted.bytes += originalSize;
        wanted.files += 1;
        if (wanted.bytes > MAX_UNPACKED_BYTES || wanted.files > MAX_FILES) throw new RangeError();
        return true;
      },
    });
    if (wanted.excel) return { ok: false, error: EXCEL };
    const read = Object.entries(files).map(([path, content]) => {
      const name = path.split("/").at(-1) ?? path;
      return { name: name.slice(0, name.lastIndexOf(".")), text: decode(content) };
    });
    return read.length > 0 ? { ok: true, value: read } : { ok: false, error: EMPTY_ZIP };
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
  readonly csv?: CsvChoices;
}

export async function readSource(bytes: Uint8Array, options: ReadOptions): Promise<Read<SourceReading>> {
  if (bytes.length > MAX_SOURCE_BYTES) return { ok: false, error: TOO_BIG };
  const files: Read<File[]> = starts(bytes, 0x50, 0x4b) ? unpack(bytes) : { ok: true, value: [{ name: null, text: decode(bytes) }] };
  if (!files.ok) return files;
  const calendars = files.value.filter((f) => f.text.trimStart().slice(0, 15).toUpperCase() === "BEGIN:VCALENDAR");
  if (calendars.length === 0) {
    const [table] = files.value;
    if (!table || table.text.trim() === "") return { ok: false, error: "That file is empty." };
    if (table.text.trimStart().startsWith("<")) return { ok: false, error: WEB_PAGE };
    const read = await readCsv(table.text, { window: options.window, zone: options.zone ?? options.fallback, choices: options.csv });
    return read.ok ? { ok: true, value: { kind: "table", ...read.value } } : read;
  }

  const readings: Reading[] = [];
  for (const { name, text } of calendars) {
    const read = await readIcs(text, { window: options.window, zone: options.zone, fallback: options.fallback, calendarName: name });
    if (!read.ok) return read;
    readings.push(read.value);
  }
  const entries = readings.flatMap((r) => r.entries);
  if (entries.length > MAX_ENTRIES) return { ok: false, error: TOO_MANY };
  const sum = (key: keyof Reading["leftOut"]) => readings.reduce((n, r) => n + r.leftOut[key], 0);
  return {
    ok: true,
    value: {
      kind: "calendar",
      entries,
      leftOut: { cancelled: sum("cancelled"), free: sum("free"), noLength: sum("noLength") },
      unreadable: readings.flatMap((r) => r.unreadable),
      zone: readings.map((r) => r.zone).find((z) => z !== null) ?? null,
      name: readings.length === 1 ? (readings[0]?.name ?? null) : null,
    },
  };
}
