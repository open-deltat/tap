import { UTCDate, utc } from "@date-fns/utc";
import { isValid, parse as parseDate } from "date-fns";
import { enUS } from "date-fns/locale";
import Papa from "papaparse";
import { collapseDisplayText } from "../display-text";
import { MAX_ENTRIES, MAX_ENTRY_MS, TOO_MANY, Temporal, type LabelKind, type Read, type Reading, type SourceEntry, type Window } from "./source";
import { takeTurns } from "./turns";

// A list of bookings as a table (.csv). Every booking system names its columns differently, and few
// say how, so the columns are guessed from their headings, shown, and can be put right by the owner
// or their assistant. A date that can be read two ways is asked about, never guessed.

export const CSV_FIELDS = [
  "start", "startTime", "end", "endTime", "duration", "wholeDay",
  "name", "firstName", "lastName", "email", "phone", "people", "title",
  "room", "staff", "place", "status", "cancelled", "showAs", "id",
] as const;
export type CsvField = (typeof CSV_FIELDS)[number];
/** Which heading holds what. */
export type CsvColumns = Readonly<Partial<Record<CsvField, string>>>;

/** Headings seen in the wild, without spaces, signs and capitals. The first field that knows a heading gets it. */
const KNOWN: Readonly<Record<CsvField, readonly string[]>> = {
  start: [
    "start", "startdate", "startdatetime", "eventstart", "eventstarttime", "startsat", "bookingstart", "bookingstartdate", "bookingdate", "appointmentdate", "reservationdate", "visitdate",
    "date", "day", "dtstart", "from", "begin", "datetime", "beginn", "datum", "anfang", "von", "startdatum", "beginntam", "termin", "buchungsdatum", "reservierungsdatum", "datedebut", "debut", "fecha", "fechainicio", "inicio", "data", "datainizio", "inizio", "startdato",
  ],
  startTime: ["starttime", "time", "begintime", "bookingtime", "visittime", "reservationtime", "appointmenttime", "fromtime", "uhrzeit", "startzeit", "beginnzeit", "beginntum", "vonuhrzeit", "zeit", "heure", "heuredebut", "hora", "horainicio", "ora", "orainizio", "tijd", "starttijd"],
  end: ["end", "enddate", "enddatetime", "eventend", "eventendtime", "endsat", "bookingend", "bookingenddate", "dtend", "to", "until", "ende", "bis", "enddatum", "endetam", "datefin", "fin", "fechafin", "datafine", "fine", "einddatum"],
  endTime: ["endtime", "finishtime", "totime", "endzeit", "endeum", "endetum", "bisuhrzeit", "heurefin", "horafin", "orafine", "eindtijd"],
  duration: ["duration", "durationminutes", "durationmin", "durationmins", "length", "minutes", "dauer", "dauermin", "dauerinminuten", "duree", "duracion", "durata", "duur"],
  wholeDay: ["alldayevent", "allday", "ganztagig", "ganztagigesereignis", "ganztägig", "ganztägigesereignis", "journeeentiere"],
  name: ["name", "fullname", "customer", "customername", "client", "clientname", "guest", "guestname", "invitee", "inviteename", "attendee", "attendeename", "bookedby", "bookername", "patient", "patientname", "member", "membername", "player", "requiredattendees", "kunde", "kundenname", "gast", "gastname", "teilnehmer", "mitglied", "gebuchtvon", "nom", "nomclient", "nombre", "cliente"],
  firstName: ["firstname", "inviteefirstname", "guestfirstname", "customerfirstname", "clientfirstname", "vorname", "prenom", "givenname", "voornaam"],
  lastName: ["lastname", "inviteelastname", "guestlastname", "customerlastname", "clientlastname", "nachname", "surname", "familyname", "nomdefamille", "apellido", "apellidos", "cognome", "achternaam"],
  email: ["email", "emailaddress", "inviteeemail", "customeremail", "guestemail", "clientemail", "attendeeemail", "memberemail", "mail", "emailadresse", "courriel", "correo", "correoelectronico"],
  phone: ["phone", "phonenumber", "mobile", "mobilenumber", "mobilephone", "telephone", "customerphone", "guestphone", "clientphone", "textremindernumber", "telefon", "telefonnummer", "handy", "mobil", "tel", "telefono", "portable"],
  people: ["partysize", "covers", "guests", "people", "size", "numberofguests", "numberofpeople", "pax", "personen", "anzahlpersonen", "gaste", "gäste", "couverts", "personnes", "personas", "comensales"],
  title: ["title", "subject", "summary", "event", "eventname", "eventtype", "eventtypename", "service", "servicename", "appointmenttype", "type", "class", "classname", "activity", "treatment", "betreff", "titel", "leistung", "terminart", "terminbetreff", "kurs", "behandlung", "sujet", "motif", "asunto", "servicio", "oggetto"],
  room: ["room", "roomname", "resource", "resourcename", "court", "courtname", "courts", "table", "tablename", "tablenumber", "tables", "seat", "space", "spacename", "facility", "pitch", "lane", "studio", "calendar", "calendarname", "equipment", "unit", "raum", "platz", "halle", "tisch", "tischnummer", "bahn", "ressource", "kalender", "salle", "terrain", "agenda", "sala", "pista", "mesa", "tavolo", "campo", "zaal", "tafel", "baan"],
  staff: ["staff", "staffname", "staffmember", "employee", "provider", "practitioner", "trainer", "coach", "instructor", "host", "hostname", "username", "teammember", "therapist", "stylist", "mitarbeiter", "behandler", "arzt", "lehrer", "kursleiter", "praticien", "empleado", "operatore"],
  place: ["location", "venue", "site", "branch", "ort", "standort", "filiale", "lieu", "lugar", "luogo", "locatie"],
  status: ["status", "bookingstatus", "appointmentstatus", "reservationstatus", "state", "buchungsstatus", "terminstatus", "statut", "estado", "stato"],
  cancelled: ["canceled", "cancelled", "iscanceled", "iscancelled", "storniert", "abgesagt", "annule", "cancelado"],
  showAs: ["showtimeas", "zeitspannezeigenals", "anzeigenals"],
  id: ["id", "uid", "bookingid", "bookingreference", "reference", "ref", "confirmationnumber", "reservationid", "appointmentid", "eventid", "eventuuid", "buchungsnummer", "buchungsid", "terminid"],
};

const letters = (heading: string): string =>
  [...heading.toLowerCase()].filter((c) => c.toUpperCase() !== c || (c >= "0" && c <= "9")).join("");

export function guessColumns(headings: readonly string[]): CsvColumns {
  const taken = new Set<string>();
  return Object.fromEntries(
    CSV_FIELDS.flatMap((field) => {
      const found = KNOWN[field].map((known) => headings.find((h) => !taken.has(h) && letters(h) === known)).find((h) => h !== undefined);
      if (found === undefined) return [];
      taken.add(found);
      return [[field, found]];
    })
  );
}

const DATES = ["yyyy-MM-dd", "yyyy/MM/dd", "yyyy.MM.dd", "yyyyMMdd", "d.M.yyyy", "d.M.yy", "d/M/yyyy", "M/d/yyyy", "d/M/yy", "M/d/yy", "d-M-yyyy", "M-d-yyyy", "d MMM yyyy", "d MMMM yyyy", "MMM d, yyyy", "MMMM d, yyyy", "MMM d yyyy", "d-MMM-yyyy"];
const WEEKDAYS = ["", "EEE ", "EEE, ", "EEEE, ", "EEEE "];
const TIMES = ["HH:mm", "HH:mm:ss", "h:mm a", "h:mma", "h:mm:ss a", "HH.mm", "HH:mm 'Uhr'", "h a", "ha"];
const JOINTS = [" ", ", ", "'T'", " 'at' ", " - "];

const DAY_FORMATS = WEEKDAYS.flatMap((w) => DATES.map((d) => w + d));
const MOMENT_FORMATS = DAY_FORMATS.flatMap((d) => JOINTS.flatMap((j) => TIMES.map((t) => d + j + t)));

/** The written time as if the clock were UTC, or null. Read in UTC so that the server's own clock changes shift nothing. */
function readAs(format: string, text: string): number | null {
  const date = parseDate(text, format, new UTCDate(2000, 0, 1), { in: utc, locale: enUS });
  return isValid(date) && date.getUTCFullYear() >= (format.includes("yy") ? 1990 : 0) && date.getUTCFullYear() < 2100 ? date.getTime() : null;
}

type Written = { readonly kind: "instants" } | { readonly kind: "format"; readonly format: string };

/**
 * How a column writes its dates or times: the ways that read every value, or nearly every one. Two
 * ways are returned when they disagree, as 03/04 does between countries.
 */
function waysToRead(values: readonly string[], formats: readonly string[]): Written[] {
  const filled = [...new Set(values)].filter((v) => v !== "");
  if (filled.length === 0) return [];
  const sample = filled.slice(0, 40);
  if (sample.every((v) => instantOf(v) !== null)) return [{ kind: "instants" }];
  const hits = (format: string, among: readonly string[]) => among.filter((v) => readAs(format, v) !== null).length;
  // Thousands of ways to write a moment are tried, so most have to fail on the first few values.
  const possible = formats.filter((format) => sample.slice(0, 3).some((v) => readAs(format, v) !== null));
  const likely = possible.map((format) => ({ format, n: hits(format, sample) })).filter(({ n }) => n >= sample.length * 0.8);
  const scored = likely.map(({ format }) => ({ format, n: hits(format, filled) }));
  const best = Math.max(0, ...scored.map((s) => s.n));
  // Formats that read every value alike are one way.
  const distinct = new Map(scored.filter((s) => s.n === best).map(({ format }) => [filled.map((v) => readAs(format, v)).join(), format]));
  return best === 0 ? [] : [...distinct.values()].map((format) => ({ kind: "format", format }));
}

/** A time that says its own offset, such as 2027-01-05T09:00:00Z. */
function instantOf(text: string): number | null {
  try {
    return Temporal.Instant.from(text.replace(" UTC", "Z").replace(" +", "+")).epochMilliseconds;
  } catch {
    return null;
  }
}

const YES = ["true", "yes", "y", "1", "x", "ja", "wahr", "oui", "si", "sí", "on"];
/** How systems say that a booking no longer takes its time. Anything else counts as booked. */
const GONE = ["cancel", "stornier", "abgesagt", "annul", "declin", "abgelehnt", "deleted", "gelöscht", "rejected", "void"];
const FREE = ["free", "frei", "libre", "available"];

const minutesIn = (text: string): number | null => {
  const [hours = "", minutes] = text.split(":");
  const value = minutes === undefined ? Number.parseInt(hours, 10) : Number.parseInt(hours, 10) * 60 + Number.parseInt(minutes, 10);
  return Number.isFinite(value) && value > 0 ? value : null;
};

export interface CsvChoices {
  readonly columns?: CsvColumns;
  /** Whether 03/04 is 3 April. Asked only where the file doesn't settle it. */
  readonly dayFirst?: boolean;
  /** For lists that say when a booking starts and not when it ends. */
  readonly lengthMinutes?: number;
}

export interface CsvReading extends Reading {
  readonly headings: readonly string[];
  readonly columns: CsvColumns;
  /** What only the owner knows. While something is asked, there are no entries. */
  readonly asks: readonly CsvAsk[];
}
export type CsvAsk =
  | { readonly ask: "columns" }
  | { readonly ask: "length" }
  /** `example` as it stands in the file, and both ways to read it. */
  | { readonly ask: "day_first"; readonly example: string; readonly dayFirst: string; readonly monthFirst: string };

const NO_TABLE = "There is no table of bookings in that file. It needs a row of headings and one row for each booking.";

interface Table {
  readonly headings: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

function tableOf(text: string): Table | null {
  // Excel writes the separator into a first line of its own.
  const lineEnd = text.indexOf("\n");
  const body = text.slice(0, 4).toLowerCase() === "sep=" && lineEnd > 0 ? text.slice(lineEnd + 1) : text;
  const { data } = Papa.parse<string[]>(body, { skipEmptyLines: "greedy" });
  // Reports often start with a title and a date range, so the headings are the row that names most columns.
  const known = data.slice(0, 12).map((row) => Object.keys(guessColumns(row.map((c) => c.trim()))).length);
  const top = known.indexOf(Math.max(...known));
  const headings = (data[top] ?? []).map((h, i) => collapseDisplayText(h) || `Column ${i + 1}`);
  const rows = data.slice(top + 1);
  return headings.length >= 2 && rows.length > 0 ? { headings, rows } : null;
}

const sayDay = (at: number) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" }).format(at);

export async function readCsv(
  text: string,
  { window, zone, choices = {} }: { window: Window; zone: string; choices?: CsvChoices }
): Promise<Read<CsvReading>> {
  const table = tableOf(text);
  if (!table) return { ok: false, error: NO_TABLE };
  if (table.rows.length > MAX_ENTRIES) return { ok: false, error: TOO_MANY };
  const { headings, rows } = table;
  const missing = Object.values(choices.columns ?? {}).find((h) => !headings.includes(h));
  if (missing !== undefined) return { ok: false, error: `There is no column called "${missing.slice(0, 60)}" in that file.` };
  const columns: CsvColumns = choices.columns ?? guessColumns(headings);
  const at = new Map(CSV_FIELDS.map((field) => [field, headings.indexOf(columns[field] ?? "")]));
  const cell = (row: readonly string[], field: CsvField): string => collapseDisplayText(row[at.get(field) ?? -1] ?? "");
  const has = (field: CsvField) => (at.get(field) ?? -1) >= 0;
  const values = (field: CsvField) => rows.map((r) => cell(r, field));
  const asking = (...asks: CsvAsk[]): Read<CsvReading> => ({
    ok: true,
    value: { entries: [], leftOut: { cancelled: 0, free: 0, noLength: 0 }, unreadable: [], zone: null, name: null, headings, columns, asks },
  });

  const starts = values("start");
  const [asDay, asMoment] = [waysToRead(starts, DAY_FORMATS), waysToRead(starts, MOMENT_FORMATS)];
  const ways = asDay.length > 0 ? asDay : asMoment;
  const [startWay, otherWay] = ways.length > 1 && choices.dayFirst !== undefined ? ways.filter((w) => w.kind === "format" && isDayFirst(w.format) === choices.dayFirst) : ways;
  if (!startWay) return asking({ ask: "columns" });
  if (otherWay && startWay.kind === "format" && otherWay.kind === "format") {
    const [day, month] = isDayFirst(startWay.format) ? [startWay.format, otherWay.format] : [otherWay.format, startWay.format];
    const example = starts.find((v) => v !== "" && readAs(day, v) !== readAs(month, v)) ?? "";
    return asking({ ask: "day_first", example, dayFirst: sayDay(readAs(day, example) ?? 0), monthFirst: sayDay(readAs(month, example) ?? 0) });
  }
  const wholeDates = startWay.kind === "format" && asDay.length > 0;

  /** The end column is written as the start column is, so the same order of day and month holds. */
  const wayOf = (field: CsvField, formats: readonly string[]): Written | undefined => {
    const found = waysToRead(values(field), formats);
    const first = startWay.kind === "format" ? isDayFirst(startWay.format) : true;
    return found.find((w) => w.kind === "instants" || isDayFirst(w.format) === first) ?? found[0];
  };
  const startTimeWay = wayOf("startTime", TIMES);
  const endDayWay = wayOf("end", DAY_FORMATS);
  const endWay = endDayWay ?? wayOf("end", MOMENT_FORMATS);
  // Some lists put a time alone under "End".
  const endTimeWay = wayOf("endTime", TIMES) ?? (endWay ? undefined : wayOf("end", TIMES));
  const endTimeField = has("endTime") ? "endTime" : "end";
  const lasts = endWay !== undefined && (endDayWay === undefined || endTimeWay !== undefined || !startTimeWay);
  if (!lasts && !endTimeWay && !has("duration") && choices.lengthMinutes === undefined && !(wholeDates && !startTimeWay)) return asking({ ask: "length" });

  const clock = (wall: number): number => Temporal.Instant.fromEpochMilliseconds(wall).toZonedDateTimeISO("UTC").toPlainDateTime().toZonedDateTime(zone).epochMilliseconds;
  const read = (way: Written | undefined, value: string): number | null =>
    way === undefined || value === "" ? null : way.kind === "instants" ? instantOf(value) : readAs(way.format, value);
  const timeOf = (way: Written | undefined, value: string): number | null => {
    const wall = read(way, value);
    return wall === null ? null : wall % DAY_MS;
  };

  const spanOf = (row: readonly string[]): { start: number; end: number; wholeDay: boolean } | "no length" | null => {
    const startValue = read(startWay, cell(row, "start"));
    if (startValue === null) return null;
    const startTime = timeOf(startTimeWay, cell(row, "startTime"));
    const wholeDay = YES.includes(cell(row, "wholeDay").toLowerCase()) || (wholeDates && startTime === null);
    if (wholeDates && startTimeWay && startTime === null && !wholeDay) return null;
    const endDay = read(endWay, cell(row, "end"));
    if (wholeDay && startWay.kind === "format") {
      const day = startValue - (startValue % DAY_MS);
      // A table writes the last day itself, where iCalendar writes the day after.
      const lastDay = endDay === null || endWay?.kind !== "format" ? day : endDay - (endDay % DAY_MS);
      return { start: clock(day), end: clock(Math.max(day, lastDay) + DAY_MS), wholeDay: true };
    }
    const start = startWay.kind === "instants" ? startValue : clock(startValue + (wholeDates ? (startTime ?? 0) : 0));
    const minutes = minutesIn(cell(row, "duration")) ?? choices.lengthMinutes ?? null;
    const endTime = timeOf(endTimeWay, cell(row, endTimeField));
    if (endDay !== null && endWay?.kind === "instants") return { start, end: endDay, wholeDay: false };
    if (endDay !== null && (endDayWay === undefined || endTime !== null)) return { start, end: clock(endDay + (endDayWay ? (endTime ?? 0) : 0)), wholeDay: false };
    if (endTime !== null && startWay.kind === "format") {
      const day = startValue - (startValue % DAY_MS);
      const end = clock(day + endTime);
      // Ends after midnight.
      return { start, end: end > start ? end : clock(day + DAY_MS + endTime), wholeDay: false };
    }
    return minutes === null ? "no length" : { start, end: start + minutes * 60_000, wholeDay: false };
  };

  const isGone = (row: readonly string[]) => {
    const status = cell(row, "status").toLowerCase();
    return YES.includes(cell(row, "cancelled").toLowerCase()) || GONE.some((word) => status.includes(word));
  };

  const entries: SourceEntry[] = [];
  const unreadable: string[] = [];
  const left = { cancelled: 0, free: 0, noLength: 0 };
  const turn = takeTurns();
  const seen = new Map<string, number>();
  for (const [i, row] of rows.entries()) {
    await turn();
    const span = spanOf(row);
    if (span === "no length") {
      left.noLength += 1;
      continue;
    }
    if (span === null || span.end <= span.start || span.end - span.start > MAX_ENTRY_MS) {
      unreadable.push(`row ${i + 1} below the headings: ${cell(row, "start") ? `"${`${cell(row, "start")} ${cell(row, "startTime")}`.trim().slice(0, 40)}"` : "no date"}`);
      continue;
    }
    if (span.end <= window.from) continue;
    const ahead = span.end > window.now;
    if (isGone(row)) {
      left.cancelled += Number(ahead);
      continue;
    }
    if (FREE.includes(cell(row, "showAs").toLowerCase())) {
      left.free += Number(ahead);
      continue;
    }
    const email = cell(row, "email") || null;
    const name = cell(row, "name") || [cell(row, "firstName"), cell(row, "lastName")].filter(Boolean).join(" ") || email;
    const label: Partial<Record<LabelKind, string>> = {
      ...(cell(row, "room") && { room: cell(row, "room") }),
      ...(cell(row, "staff") && { staff: cell(row, "staff") }),
      ...(cell(row, "place") && { place: cell(row, "place") }),
    };
    // A booking keeps its number in the next export. Without one it is known by what the row says, and
    // rows that say the same are told apart by counting: eight nameless places in one class are eight.
    const id = cell(row, "id");
    const said = id ? `id ${id}` : JSON.stringify([span.start, span.end, name, email, cell(row, "title"), label]);
    const times = (seen.get(said) ?? 0) + 1;
    seen.set(said, times);
    if (times > 1 && !id && name !== null) continue;
    entries.push({
      uid: times > 1 && !id ? `${said} ${times}` : said,
      ...span,
      unconfirmed: cell(row, "status").toLowerCase().includes("tentative"),
      title: cell(row, "title") || null,
      name: name || null,
      email,
      phone: cell(row, "phone") || null,
      people: minutesIn(cell(row, "people")),
      labels: label,
    });
  }
  return { ok: true, value: { entries, leftOut: left, unreadable, zone: null, name: null, headings, columns, asks: [] } };
}

const DAY_MS = 86_400_000;
const isDayFirst = (format: string): boolean => format.indexOf("d") < format.indexOf("M") || format.indexOf("y") < format.indexOf("d");
