import { UTCDate, utc } from "@date-fns/utc";
import { isValid, parse as parseDate } from "date-fns";
import { enUS } from "date-fns/locale";
import Papa from "papaparse";
import { collapseDisplayText } from "../display-text";
import { durationOf, unitOf, type Unit } from "./durations";
import { MAX_ENTRIES, MAX_ENTRY_MS, TOO_MANY, Temporal, type LabelKind, type Mention, type Read, type Reading, type SourceEntry, type Unsure, type Window } from "./source";
import { takeTurns } from "./turns";

// A list of bookings as a table (.csv). Every booking system names its columns differently, and few
// say how, so the columns are guessed from their headings, shown, and can be put right by the owner
// or their assistant. What can be read two ways is asked about, and a row that cannot be read is named.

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
    "start", "startdate", "startdatetime", "eventstart", "eventstarttime", "startsat", "bookingstart", "bookingstartdate", "appointmentdate", "visitdate", "date", "day", "dtstart", "from", "begin", "datetime",
    "bookingdate", "reservationdate",
    "beginn", "datum", "anfang", "von", "startdatum", "beginntam", "termin", "buchungsdatum", "reservierungsdatum", "datedebut", "debut", "fecha", "fechainicio", "inicio", "data", "datainizio", "inizio", "startdato",
  ],
  startTime: ["starttime", "time", "begintime", "bookingtime", "visittime", "reservationtime", "appointmenttime", "fromtime", "uhrzeit", "startzeit", "beginnzeit", "beginntum", "vonuhrzeit", "zeit", "heure", "heuredebut", "hora", "horainicio", "ora", "orainizio", "tijd", "starttijd"],
  end: ["end", "enddate", "enddatetime", "eventend", "eventendtime", "endsat", "bookingend", "bookingenddate", "dtend", "to", "until", "ende", "bis", "enddatum", "endetam", "datefin", "fin", "fechafin", "datafine", "fine", "einddatum"],
  endTime: ["endtime", "finishtime", "totime", "endzeit", "endeum", "endetum", "bisuhrzeit", "heurefin", "horafin", "orafine", "eindtijd"],
  duration: ["duration", "durationminutes", "durationmin", "durationmins", "durationhours", "durationhrs", "length", "minutes", "hours", "dauer", "dauermin", "dauerinminuten", "dauerinstunden", "dauerstunden", "stunden", "duree", "duracion", "durata", "duur"],
  wholeDay: ["alldayevent", "allday", "ganztagig", "ganztagigesereignis", "ganztägig", "ganztägigesereignis", "journeeentiere"],
  name: ["name", "fullname", "customer", "customername", "client", "clientname", "guest", "guestname", "invitee", "inviteename", "attendee", "attendeename", "bookedby", "bookername", "patient", "patientname", "member", "membername", "player", "requiredattendees", "kunde", "kundenname", "gast", "gastname", "teilnehmer", "mitglied", "gebuchtvon", "nom", "nomclient", "nombre", "cliente"],
  firstName: ["firstname", "inviteefirstname", "guestfirstname", "customerfirstname", "clientfirstname", "vorname", "prenom", "givenname", "voornaam"],
  lastName: ["lastname", "inviteelastname", "guestlastname", "customerlastname", "clientlastname", "nachname", "surname", "familyname", "nomdefamille", "apellido", "apellidos", "cognome", "achternaam"],
  email: ["email", "emailaddress", "inviteeemail", "customeremail", "guestemail", "clientemail", "attendeeemail", "memberemail", "mail", "emailadresse", "courriel", "correo", "correoelectronico"],
  phone: ["phone", "phonenumber", "mobile", "mobilenumber", "mobilephone", "telephone", "customerphone", "guestphone", "clientphone", "textremindernumber", "telefon", "telefonnummer", "handy", "mobil", "tel", "telefono", "portable"],
  people: ["partysize", "covers", "guests", "people", "size", "numberofguests", "numberofpeople", "pax", "personen", "anzahlpersonen", "gaste", "gäste", "couverts", "personnes", "personas", "comensales"],
  title: ["title", "subject", "summary", "event", "eventname", "eventtype", "eventtypename", "service", "servicename", "appointmenttype", "type", "class", "classname", "activity", "treatment", "betreff", "titel", "leistung", "terminart", "terminbetreff", "kurs", "behandlung", "sujet", "motif", "asunto", "servicio", "oggetto"],
  room: ["room", "rooms", "roomname", "resource", "resources", "resourcename", "court", "courtname", "courts", "table", "tablename", "tablenumber", "tables", "seat", "seats", "space", "spaces", "spacename", "facility", "pitch", "lane", "studio", "calendar", "calendarname", "equipment", "unit", "raum", "räume", "platz", "plätze", "halle", "tisch", "tische", "tischnummer", "bahn", "ressource", "ressourcen", "kalender", "salle", "terrain", "agenda", "sala", "pista", "mesa", "tavolo", "campo", "zaal", "tafel", "baan"],
  staff: ["staff", "staffname", "staffmember", "employee", "provider", "practitioner", "trainer", "coach", "instructor", "host", "hostname", "username", "teammember", "therapist", "stylist", "mitarbeiter", "behandler", "arzt", "lehrer", "kursleiter", "praticien", "empleado", "operatore"],
  place: ["location", "venue", "site", "branch", "ort", "standort", "filiale", "lieu", "lugar", "luogo", "locatie"],
  status: ["status", "bookingstatus", "appointmentstatus", "reservationstatus", "state", "buchungsstatus", "terminstatus", "statut", "estado", "stato"],
  cancelled: ["canceled", "cancelled", "iscanceled", "iscancelled", "storniert", "abgesagt", "annule", "cancelado"],
  showAs: ["showtimeas", "zeitspannezeigenals", "anzeigenals"],
  id: ["id", "uid", "bookingid", "bookingreference", "reference", "ref", "confirmationnumber", "reservationid", "appointmentid", "eventid", "eventuuid", "buchungsnummer", "buchungsid", "terminid"],
};
/** Headings that say the booking begins then. Any other date may just as well be the day it was made. */
const SAYS_START = ["start", "startdate", "startdatetime", "eventstart", "eventstarttime", "startsat", "bookingstart", "bookingstartdate", "appointmentdate", "visitdate", "dtstart", "from", "begin", "beginn", "anfang", "von", "startdatum", "beginntam", "datedebut", "debut", "fechainicio", "inicio", "datainizio", "inizio", "startdato"];
/** Dates that certainly are not when the booking is. */
const OTHER_DATES = ["created", "createdat", "createdon", "datecreated", "createddate", "eventcreateddatetime", "datescheduled", "daterescheduled", "bookedon", "bookedat", "datebooked", "madeon", "updated", "updatedat", "lastmodified", "modified", "canceledat", "cancelledat", "paiddate", "datepaid", "birthday", "birthdate", "dateofbirth", "dob", "erstelltam", "erstellt", "gebuchtam", "geändertam", "geburtsdatum", "geburtstag", "storniertam", "creele", "datecreation"];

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
 * How a column writes its dates or times: the ways that read every value, or else the most, which
 * has to be half of them. Two ways are returned when they disagree, as 03/04 does between countries.
 */
async function waysToRead(values: readonly string[], formats: readonly string[], turn: () => Promise<void>): Promise<Written[]> {
  await turn();
  const filled = [...new Set(values)].filter((v) => v !== "");
  if (filled.length === 0) return [];
  const sample = filled.slice(0, 40);
  if (sample.filter((v) => instantOf(v) !== null).length >= sample.length / 2) return [{ kind: "instants" }];
  // Thousands of ways to write a moment are tried, so most have to fail on the first few values.
  const possible = formats.filter((format) => sample.slice(0, 5).some((v) => readAs(format, v) !== null));
  const likely = possible.filter((format) => sample.filter((v) => readAs(format, v) !== null).length >= sample.length / 2);
  const scored: { format: string; n: number; read: string }[] = [];
  for (const format of likely) {
    const read: (number | null)[] = [];
    for (const value of filled) {
      await turn();
      read.push(readAs(format, value));
    }
    scored.push({ format, n: read.filter((r) => r !== null).length, read: read.join() });
  }
  const best = Math.max(0, ...scored.map((s) => s.n));
  // Formats that read every value alike are one way.
  const distinct = new Map(scored.filter((s) => s.n === best).map(({ format, read }) => [read, format]));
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

const RANGE_JOINTS = [" - ", "-", "–", "—", " to ", " bis "];
/** "09:00-10:00" as its two times. */
function rangeIn(text: string): [string, string] | null {
  const parts = RANGE_JOINTS.map((joint) => text.split(joint).map((p) => p.trim())).find((p) => p.length === 2 && p.every((time) => TIMES.some((format) => readAs(format, time) !== null)));
  const [from, to] = parts ?? [];
  return from !== undefined && to !== undefined ? [from, to] : null;
}

const YES = ["true", "yes", "y", "1", "x", "ja", "wahr", "oui", "si", "sí", "on"];
const NO = ["", "false", "no", "n", "0", "nein", "falsch", "non", "off", "-"];
/** A status that begins with one of these no longer takes its time. */
const GONE = ["cancelled", "canceled", "storniert", "abgesagt", "annulé", "annulée", "annule", "annulliert", "annullato", "annullata", "cancelado", "cancelada", "declined", "abgelehnt", "deleted", "gelöscht", "rejected", "void", "voided"];
/** A status with one of these in it might say so too: "Not cancelled", "Cancellation requested". */
const MAYBE_GONE = ["cancel", "stornier", "abgesagt", "annul", "declin", "abgelehnt", "delet", "gelöscht", "reject", "void"];
const FREE = ["free", "frei", "libre", "available"];

const countIn = (text: string): number | null => {
  const value = Number(text);
  return text !== "" && Number.isInteger(value) && value > 0 ? value : null;
};

export interface CsvChoices {
  readonly columns?: CsvColumns;
  /** Which of several dates is the day of the booking. */
  readonly startColumn?: string;
  /** Whether 03/04 is 3 April. Asked only where the file doesn't settle it. */
  readonly dayFirst?: boolean;
  /** For lists that say when a booking starts and not when it ends. */
  readonly lengthMinutes?: number;
  /** What a length written as a number alone counts. */
  readonly lengthUnit?: Unit;
}

export interface CsvReading extends Reading {
  readonly headings: readonly string[];
  readonly columns: CsvColumns;
  /** What only the owner knows. While something is asked, there are no entries. */
  readonly asks: readonly CsvAsk[];
  /** Every answer and guess this was read with, so that the next export is read the same way. */
  readonly readWith: CsvChoices;
  /** Whether the table has a column of rooms, or a file for each. */
  readonly hasRooms: boolean;
}
export type CsvAsk =
  | { readonly ask: "columns" }
  | { readonly ask: "length" }
  /** Several columns hold dates. `example` as it stands in the first row. */
  | { readonly ask: "start_column"; readonly options: readonly { readonly heading: string; readonly example: string }[] }
  | { readonly ask: "length_unit"; readonly heading: string; readonly example: string }
  /** `example` as it stands in the file, and both ways to read it. */
  | { readonly ask: "day_first"; readonly example: string; readonly dayFirst: string; readonly monthFirst: string };

const NO_TABLE = "There is no table of bookings in that file. It needs a row of headings and one row for each booking.";
const DIFFERENT_TABLES = "The tables in that .zip file have different columns. Give us them one at a time.";

export interface CsvFile {
  /** Null for a file that came alone. Of several, each is a room of that name, unless a column says otherwise. */
  readonly name: string | null;
  readonly text: string;
}

interface Row {
  readonly cells: readonly string[];
  readonly file: string | null;
  /** As a spreadsheet counts it. */
  readonly number: number;
}
interface Table {
  readonly headings: readonly string[];
  readonly rows: readonly Row[];
}

function tableOf({ name, text }: CsvFile): Table | null {
  // Excel writes the separator into a first line of its own, and doesn't show it.
  const lineEnd = text.indexOf("\n");
  const body = text.slice(0, 4).toLowerCase() === "sep=" && lineEnd > 0 ? text.slice(lineEnd + 1) : text;
  const { data } = Papa.parse<string[]>(body);
  const rows = data.map((cells, i): Row => ({ cells, file: name, number: i + 1 })).filter(({ cells }) => cells.some((c) => c.trim() !== ""));
  // Reports often start with a title and a date range, so the headings are the row that names most columns.
  const known = rows.slice(0, 12).map(({ cells }) => Object.keys(guessColumns(cells.map((c) => c.trim()))).length);
  const top = known.indexOf(Math.max(...known));
  const headings = (rows[top]?.cells ?? []).map((h, i) => collapseDisplayText(h) || `Column ${i + 1}`);
  return headings.length >= 2 ? { headings, rows: rows.slice(top + 1) } : null;
}

const sayDay = (at: number) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" }).format(at);
const quoted = (text: string) => `“${text.slice(0, 40)}”`;

/** Which column holds what, going by the headings and by what stands under them. */
async function settleColumns({ headings, rows }: Table, choices: CsvChoices, turn: () => Promise<void>): Promise<{ columns: CsvColumns; ask: CsvAsk | null }> {
  if (choices.columns) return { columns: choices.columns, ask: null };
  const guess = guessColumns(headings);
  const under = (heading: string): string[] => {
    const i = headings.indexOf(heading);
    return [...new Set(rows.map(({ cells }) => collapseDisplayText(cells[i] ?? "")).filter((v) => v !== ""))].slice(0, 40);
  };
  const holds = async (heading: string, formats: readonly string[]) => {
    const values = under(heading);
    return values.some((v) => [...v].some((c) => c >= "0" && c <= "9")) && (await waysToRead(values, formats, turn)).length > 0;
  };
  const isDate = async (heading: string) => (await holds(heading, DAY_FORMATS)) || (await holds(heading, MOMENT_FORMATS));
  const isTime = async (heading: string) => (await holds(heading, TIMES)) || under(heading).some((v) => rangeIn(v) !== null);
  const only = async (among: readonly string[], test: (heading: string) => Promise<boolean>): Promise<string[]> => {
    const passed: string[] = [];
    for (const heading of among) if (await test(heading)) passed.push(heading);
    return passed;
  };

  const meant = headings.filter((h) => KNOWN.start.includes(letters(h)));
  const dates = await only(meant, isDate);
  const sure = dates.filter((h) => SAYS_START.includes(letters(h)));
  const assigned = new Set(Object.values(guess));
  // Beside a heading that says "start", another date is something else. Beside "Booking date" it may be the one.
  const unnamed = sure.length > 0 ? [] : await only(headings.filter((h) => !assigned.has(h) && !meant.includes(h) && !OTHER_DATES.includes(letters(h))), isDate);
  const candidates = [...new Set([...dates, ...(dates.length > 0 ? unnamed : [])])];
  const chosen = choices.startColumn;
  if (candidates.length > 1 && chosen === undefined) {
    return { columns: guess, ask: { ask: "start_column", options: candidates.map((heading) => ({ heading, example: under(heading)[0] ?? "" })) } };
  }
  // "Start Time" can hold the day as well, and then it is the start.
  const whole = async (heading: string | undefined) => (heading !== undefined && (await holds(heading, MOMENT_FORMATS)) ? heading : undefined);
  const start = chosen ?? candidates[0] ?? (await whole(guess.startTime)) ?? guess.start;
  const end = guess.end ?? (await whole(guess.endTime));
  const others = Object.entries({ ...guess, ...(end !== undefined && { end }) }).filter(([field, heading]) => field !== "start" && heading !== start && !(field === "endTime" && heading === end));
  // "Date, From, To": the column that would be the start holds a time alone.
  const [time] = guess.startTime === undefined || guess.startTime === start ? await only(meant.filter((h) => h !== start && !others.some(([, o]) => o === h)), isTime) : [];
  return { columns: { ...Object.fromEntries(others), ...(start !== undefined && { start }), ...(time !== undefined && { startTime: time }) }, ask: null };
}

type Span = { readonly start: number; readonly end: number; readonly wholeDay: boolean };
/** Why a row could not be read, and the day it is on if that much is clear. */
type Odd = { readonly problem: string; readonly day: number | null };

export async function readCsv(files: readonly CsvFile[], { window, zone, choices = {} }: { window: Window; zone: string; choices?: CsvChoices }): Promise<Read<CsvReading>> {
  const tables = files.map((file) => ({ file, table: tableOf(file) }));
  const filled = tables.flatMap(({ table }) => (table && table.rows.length > 0 ? [table] : []));
  const [some] = filled;
  if (!some) return { ok: false, error: NO_TABLE };
  if (filled.some((t) => t.headings.join("\n") !== some.headings.join("\n"))) return { ok: false, error: DIFFERENT_TABLES };
  const { headings } = some;
  const rows = filled.flatMap((t) => t.rows);
  if (rows.length > MAX_ENTRIES) return { ok: false, error: TOO_MANY };
  const missing = [...Object.values(choices.columns ?? {}), choices.startColumn].find((h) => h !== undefined && !headings.includes(h));
  if (missing !== undefined) return { ok: false, error: `There is no column called "${missing.slice(0, 60)}" in that file.` };

  const turn = takeTurns();
  const { columns, ask } = await settleColumns({ headings, rows }, choices, turn);
  const at = new Map(CSV_FIELDS.map((field) => [field, headings.indexOf(columns[field] ?? "")]));
  const cell = (row: Row, field: CsvField): string => collapseDisplayText(row.cells[at.get(field) ?? -1] ?? "");
  const has = (field: CsvField) => (at.get(field) ?? -1) >= 0;
  const values = (field: CsvField) => rows.map((r) => cell(r, field));
  const several = files.length > 1;
  const hasRooms = columns.room !== undefined || several;
  const asking = (...asks: CsvAsk[]): Read<CsvReading> => ({
    ok: true,
    value: { entries: [], leftOut: { cancelled: [], free: [] }, unsure: [], unknownZones: [], zone: null, name: null, headings, columns, asks, readWith: choices, hasRooms },
  });
  if (ask) return asking(ask);

  const starts = values("start");
  const asDay = await waysToRead(starts, DAY_FORMATS, turn);
  const ways = asDay.length > 0 ? asDay : await waysToRead(starts, MOMENT_FORMATS, turn);
  const [startWay, otherWay] = ways.length > 1 && choices.dayFirst !== undefined ? ways.filter((w) => w.kind === "format" && isDayFirst(w.format) === choices.dayFirst) : ways;
  if (!startWay) return asking({ ask: "columns" });
  if (otherWay && startWay.kind === "format" && otherWay.kind === "format") {
    const [day, month] = isDayFirst(startWay.format) ? [startWay.format, otherWay.format] : [otherWay.format, startWay.format];
    const example = starts.find((v) => v !== "" && readAs(day, v) !== readAs(month, v)) ?? "";
    return asking({ ask: "day_first", example, dayFirst: sayDay(readAs(day, example) ?? 0), monthFirst: sayDay(readAs(month, example) ?? 0) });
  }
  const wholeDates = startWay.kind === "format" && asDay.length > 0;

  /** The end column is written as the start column is, so the same order of day and month holds. */
  const wayOf = async (written: readonly string[], formats: readonly string[]): Promise<Written | undefined> => {
    const found = await waysToRead(written, formats, turn);
    const sameOrder = startWay.kind === "format" ? isDayFirst(startWay.format) : true;
    return found.find((w) => w.kind === "instants" || isDayFirst(w.format) === sameOrder) ?? found[0];
  };
  // "09:00-10:00" in the column of the start is both times.
  const ranges = new Map([...new Set(values("startTime"))].flatMap((v) => {
    const range = rangeIn(v);
    return range ? [[v, range]] : [];
  }));
  const startTimeIn = (row: Row): string => ranges.get(cell(row, "startTime"))?.[0] ?? cell(row, "startTime");
  const startTimeWay = await wayOf(rows.map(startTimeIn), TIMES);
  const endDayWay = await wayOf(values("end"), DAY_FORMATS);
  const endWay = endDayWay ?? (await wayOf(values("end"), MOMENT_FORMATS));
  // Some lists put a time alone under "End".
  const endTimeField = has("endTime") || endWay ? "endTime" : "end";
  /** The end of the day is written 24:00 or 00:00. */
  const endTimeIn = (row: Row): string => {
    const written = cell(row, endTimeField) || (ranges.get(cell(row, "startTime"))?.[1] ?? "");
    return written === "24:00" || written === "24:00:00" ? "00:00" : written;
  };
  const endTimeWay = await wayOf(rows.map(endTimeIn), TIMES);

  const lengths = new Map([...new Set(values("duration"))].map((v) => [v, durationOf(v)]));
  const bare = [...lengths].flatMap(([text, d]) => (d && "bare" in d ? [{ text, value: d.bare }] : []));
  const lengthUnit = choices.lengthUnit ?? unitOf(columns.duration ?? "", bare.map((b) => b.value)) ?? undefined;
  const [bareExample] = bare;
  if (bareExample && lengthUnit === undefined) return asking({ ask: "length_unit", heading: columns.duration ?? "", example: bareExample.text });

  const lasts = endWay !== undefined && (endDayWay === undefined || endTimeWay !== undefined || !startTimeWay);
  if (!lasts && !endTimeWay && !has("duration") && choices.lengthMinutes === undefined && !(wholeDates && !startTimeWay)) return asking({ ask: "length" });

  const clock = (wall: number): number => Temporal.Instant.fromEpochMilliseconds(wall).toZonedDateTimeISO("UTC").toPlainDateTime().toZonedDateTime(zone).epochMilliseconds;
  const read = (way: Written | undefined, value: string): number | null =>
    way === undefined || value === "" ? null : way.kind === "instants" ? instantOf(value) : readAs(way.format, value);
  const timeOf = (way: Written | undefined, value: string): number | null => {
    // "2pm" is clear in a column of 14:00 too. A plain 2:00 in a column of 2:00 PM is not.
    const wall = read(way, value) ?? (value === "" ? null : (TIMES.filter((f) => f.includes("a")).map((f) => readAs(f, value)).find((w) => w !== null) ?? null));
    return wall === null ? null : wall % DAY_MS;
  };

  const spanOf = (row: Row): Span | Odd => {
    const [startCell, startTimeCell, endCell, endTimeCell, lengthCell] = [cell(row, "start"), startTimeIn(row), cell(row, "end"), endTimeIn(row), cell(row, "duration")];
    if (startCell === "") return { problem: "has no date", day: null };
    const startValue = read(startWay, startCell);
    if (startValue === null) return { problem: `has a date we cannot read, ${quoted(startCell)}`, day: null };
    const odd = (problem: string): Odd => ({ problem, day: startValue });
    if (row.cells.slice(headings.length).some((c) => c.trim() !== "")) return odd("has more cells than the table has headings");

    const startTime = timeOf(startTimeWay, startTimeCell);
    const flagged = YES.includes(cell(row, "wholeDay").toLowerCase());
    if (!flagged && startTimeCell !== "" && startTime === null) return odd(`has a start time we cannot read, ${quoted(startTimeCell)}`);
    if (!flagged && wholeDates && startTimeWay && startTime === null) return odd("has no start time");
    const wholeDay = flagged || (wholeDates && startTime === null);

    const endDay = read(endWay, endCell);
    const endTime = timeOf(endTimeWay, endTimeCell);
    if (endCell !== "" && endDay === null && !(endTimeField === "end" && endTime !== null)) return odd(`has an end we cannot read, ${quoted(endCell)}`);
    if (endTimeCell !== "" && endTime === null) return odd(`has an end we cannot read, ${quoted(endTimeCell)}`);

    if (wholeDay && startWay.kind === "format") {
      const day = startValue - (startValue % DAY_MS);
      const lastDay = endDay === null || endWay?.kind !== "format" ? day : endDay - (endDay % DAY_MS);
      // A table writes the last day itself. One that ends at midnight writes the day after, as iCalendar does.
      const next = lastDay > day && (endTime === 0 || (endDayWay === undefined && endDay !== null && endDay % DAY_MS === 0));
      return { start: clock(day), end: clock(next ? lastDay : Math.max(day, lastDay) + DAY_MS), wholeDay: true };
    }
    const start = startWay.kind === "instants" ? startValue : clock(startValue + (wholeDates ? (startTime ?? 0) : 0));
    if (endDay !== null && endWay?.kind === "instants") return { start, end: endDay, wholeDay: false };
    if (endDay !== null && (endDayWay === undefined || endTime !== null)) return { start, end: clock(endDay + (endDayWay ? (endTime ?? 0) : 0)), wholeDay: false };
    if (endTime !== null && startWay.kind === "format") {
      const day = startValue - (startValue % DAY_MS);
      const end = clock(day + endTime);
      // Ends after midnight.
      return { start, end: end > start ? end : clock(day + DAY_MS + endTime), wholeDay: false };
    }
    const length = lengths.get(lengthCell) ?? null;
    if (lengthCell !== "" && length === null) return odd(`has a length we cannot read, ${quoted(lengthCell)}`);
    const minutes = length === null ? choices.lengthMinutes : "minutes" in length ? length.minutes : length.bare * (lengthUnit === "hours" ? 60 : 1);
    return minutes === undefined ? odd("has no end and no length") : { start, end: start + Math.round(minutes * 60_000), wholeDay: false };
  };
  const checked = (span: Span | Odd): Span | Odd => {
    if ("problem" in span) return span;
    const day = span.start;
    if (span.end <= span.start) return { problem: "ends before it begins", day };
    return span.end - span.start > MAX_ENTRY_MS ? { problem: "lasts longer than a year", day } : span;
  };

  const found: SourceEntry[] = [];
  const unsure: Unsure[] = tables.flatMap(({ file, table }) => (table && table.rows.length > 0 ? [] : [{ what: `The file ${quoted(file.name ?? "")}`, at: null, problem: "has no bookings in it", copied: false }]));
  const left: { cancelled: Mention[]; free: Mention[] } = { cancelled: [], free: [] };
  for (const row of rows) {
    await turn();
    const span = checked(spanOf(row));
    const email = cell(row, "email") || null;
    const name = cell(row, "name") || [cell(row, "firstName"), cell(row, "lastName")].filter(Boolean).join(" ") || email;
    const title = cell(row, "title") || null;
    const place = `${row.file === null || !several ? "" : `${row.file}, `}row ${row.number}`;
    const status = cell(row, "status").toLowerCase();
    const [firstWord = ""] = status.split(" ");
    const cancelled = cell(row, "cancelled").toLowerCase();
    const isGone = YES.includes(cancelled) || GONE.includes(firstWord);
    if ("problem" in span) {
      const over = span.day !== null && span.day < window.now - 2 * DAY_MS;
      if (!over && !isGone) unsure.push({ what: `${place}: ${[cell(row, "start"), cell(row, "startTime"), name ?? title].filter(Boolean).join(", ") || "empty"}`, at: null, problem: span.problem, copied: false });
      continue;
    }
    if (span.end <= window.from) continue;
    const ahead = span.end > window.now;
    const mention = { what: `${name ?? title ?? "a booking"} (${place})`, at: span.start };
    if (isGone || FREE.includes(cell(row, "showAs").toLowerCase())) {
      if (ahead) left[isGone ? "cancelled" : "free"].push(mention);
      continue;
    }
    const maybe = MAYBE_GONE.some((word) => status.includes(word)) ? status : NO.includes(cancelled) ? null : cancelled;
    if (maybe !== null && ahead) unsure.push({ ...mention, problem: `says ${quoted(maybe)}, so its time stays taken`, copied: true });
    // Lines in one cell are several rooms, and would be one after this.
    const lines = (field: Exclude<LabelKind, "calendar">) => (row.cells[at.get(field) ?? -1] ?? "").split("\n").map(collapseDisplayText).filter(Boolean);
    const room = columns.room === undefined && several && row.file !== null ? [row.file] : lines("room");
    const labels = Object.fromEntries(Object.entries({ room, staff: lines("staff"), place: lines("place") }).filter(([, names]) => names.length > 0));
    const id = cell(row, "id");
    // A booking keeps its number in the next export. Without one it is known by what the row says.
    const uid = id ? `id ${id}` : JSON.stringify([span.start, span.end, name, email, title, labels]);
    found.push({ uid, ...span, unconfirmed: status.includes("tentative"), title, name, email, phone: cell(row, "phone") || null, people: countIn(cell(row, "people")), labels });
  }
  return {
    ok: true,
    value: {
      entries: eachItsOwn(found),
      leftOut: left,
      unsure,
      unknownZones: [],
      zone: null,
      name: null,
      headings,
      columns,
      asks: [],
      readWith: { columns, ...(startWay.kind === "format" && isNumbered(startWay.format) && { dayFirst: isDayFirst(startWay.format) }), lengthMinutes: choices.lengthMinutes, lengthUnit },
      hasRooms,
    },
  };
}

/** Rows with the same number at the same time, or that say the same, are as many places as there are rows. In an order that a newer export keeps. */
function eachItsOwn(entries: readonly SourceEntry[]): SourceEntry[] {
  const said = (e: SourceEntry) => JSON.stringify([e.labels, e.name, e.title]);
  return [...Map.groupBy(entries, (e) => JSON.stringify([e.uid, e.start, e.end])).values()].flatMap((same) =>
    same.length === 1 ? same : [...same].sort((a, b) => (said(a) < said(b) ? -1 : said(a) > said(b) ? 1 : 0)).map((e, i) => (i === 0 ? e : { ...e, uid: `${e.uid} ${i + 1}` }))
  );
}

const DAY_MS = 86_400_000;
const isDayFirst = (format: string): boolean => format.indexOf("d") < format.indexOf("M") || format.indexOf("y") < format.indexOf("d");
/** 03/04/2027, where day and month can be taken for each other. */
const isNumbered = (format: string): boolean => !format.includes("MMM") && format.indexOf("y") > format.indexOf("M");
