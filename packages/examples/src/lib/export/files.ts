import { SETTINGS_FILE, noteOf, partsOf, placeName, settingsFile, type OwnBooking, type OwnCalendar, type OwnCalendars } from "../formats/settings-file";
import { renderCalendar, type IcsEvent } from "../ics";
import { spreadsheet } from "../import/list-file";
import { Temporal, isWholeDays } from "../import/source";
import { TABLE_COLUMNS, type TableColumn } from "../import/table-form";
import type { TextFile } from "./zip";

// The same calendars three times: for any calendar program, for a spreadsheet, and for the import here,
// which reads nothing but the settings file.

const NAMELESS = "Booked";

const wall = (at: number, zone: string) => Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone);

function eventOf(b: OwnBooking, zone: string): IcsEvent {
  const [start, end] = [Date.parse(b.start), Date.parse(b.end)];
  const day = (at: number) => wall(at, zone).toPlainDate().toString();
  return {
    uid: `${b.id}@deltat`,
    start,
    end,
    ...(b.wholeDay && isWholeDays({ start, end }, zone) && { days: { first: day(start), after: day(end) } }),
    summary: b.name ?? NAMELESS,
    location: b.tables?.join(", "),
    // Not as somebody invited: a calendar program could then write to every guest.
    description: [b.email, noteWithAnswers(b)].filter((line) => line !== null).join("\n"),
  };
}

/** Neither of the two has another place for what the guest answered. */
const noteWithAnswers = (b: OwnBooking): string | null => [noteOf(b), ...(b.answers ?? []).map((a) => `${a.question}: ${a.answer}`)].filter((line) => line !== null).join("\n") || null;

async function icsFile(calendar: OwnCalendar, now: number, turn: () => Promise<void>): Promise<string> {
  const { id, name, timezone: zone, closed, bookings } = calendar;
  const events: IcsEvent[] = closed.map((c) => {
    const [start, end] = [Date.parse(c.start), Date.parse(c.end)];
    // The same in every export for as long as it is closed.
    const table = partsOf(calendar).findIndex((i) => i.name === c.table);
    return { uid: `closed-${start}-${end}${table < 0 ? "" : `-${table}`}-${id}@deltat`, start, end, summary: "Closed", location: c.table };
  });
  for (const booking of bookings) {
    await turn();
    events.push(eventOf(booking, zone));
  }
  return renderCalendar({ name, zone, events, now });
}

async function table(calendars: readonly OwnCalendar[], turn: () => Promise<void>): Promise<string> {
  const oneClock = new Set(calendars.map((c) => c.timezone)).size <= 1;
  /** As its owner reads it. The offset is there only where the time says nothing without it: in the hour that a night has twice, and beside calendars with another clock. */
  const written = (iso: string, zone: string): string => {
    const at = wall(Date.parse(iso), zone);
    const plain = at.toPlainDateTime();
    const isTwice = plain.toZonedDateTime(zone, { disambiguation: "earlier" }).offset !== plain.toZonedDateTime(zone, { disambiguation: "later" }).offset;
    const said = plain.toString({ smallestUnit: plain.second === 0 ? "minute" : "second" }).replace("T", " ");
    return oneClock && !isTwice ? said : `${said}${at.offset}`;
  };
  const rows: (readonly string[])[] = [TABLE_COLUMNS];
  for (const calendar of calendars) {
    for (const b of calendar.bookings) {
      await turn();
      for (const on of b.tables ?? [null]) {
        const cells: Record<TableColumn, string> = {
          start: written(b.start, calendar.timezone),
          end: written(b.end, calendar.timezone),
          room: on !== null && calendars.length === 1 ? on : placeName(calendar, on),
          name: b.name ?? NAMELESS,
          email: b.email ?? "",
          note: noteWithAnswers(b) ?? "",
          people: "",
        };
        rows.push(TABLE_COLUMNS.map((column) => cells[column]));
      }
    }
  }
  return spreadsheet(rows);
}

/** What Windows, macOS and Linux all take as the name of a file, each once whatever the case. */
export function fileNames(names: readonly string[]): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    const safe = [...name].map((c) => ('/\\:*?"<>|'.includes(c) ? "-" : c)).join("");
    // Windows keeps a few names for itself and drops a dot or a space at the end.
    const kept = safe.split(".").filter((part) => part.trim() !== "").join(".").trim();
    const base = kept === "" ? "Calendar" : RESERVED.has(kept.toLowerCase().split(".")[0] ?? "") ? `Calendar ${kept}` : kept;
    const numbered = [base, ...Array.from({ length: names.length + 1 }, (_, i) => `${base} ${i + 2}`)].find((candidate) => !used.has(candidate.toLowerCase())) ?? base;
    used.add(numbered.toLowerCase());
    return numbered;
  });
}
const RESERVED = new Set(["con", "prn", "aux", "nul", ...Array.from({ length: 9 }, (_, i) => [`com${i + 1}`, `lpt${i + 1}`]).flat()]);

export async function filesOf(all: OwnCalendars, turn: () => Promise<void>): Promise<TextFile[]> {
  const names = fileNames(all.calendars.map((c) => c.name));
  const files: TextFile[] = [];
  for (const [i, calendar] of all.calendars.entries()) files.push({ name: `${names[i]}.ics`, text: await icsFile(calendar, all.exportedAt, turn) });
  return [...files, { name: "bookings.csv", text: await table(all.calendars, turn) }, { name: SETTINGS_FILE, text: settingsFile(all) }];
}
