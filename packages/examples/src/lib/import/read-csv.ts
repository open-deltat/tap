import Papa from "papaparse";
import { collapseDisplayText } from "../display-text";
import { DAYS, MOMENTS, TIMES, dayWithin, instantOf, isDayFirst, isNumbered, mentionsTime, rangeIn, readAs, readBy, waysToRead, weekdaysIn, weekdaysWithin, type Written } from "./dates";
import { durationOf, mentionsLength, unitOf, type Unit } from "./durations";
import { daysOf, guessPattern, isOnce, soundsRepeating, timesIn, type Pattern } from "./repeats";
import { MAX_ENTRIES, MAX_ENTRY_MS, TOO_MANY, Temporal, type LabelKind, type Mention, type NotUsed, type Read, type Reading, type SourceEntry, type Unsure, type When, type Window } from "./source";
import { NO, YES, isStatus, mayBeGone, stateOf, stateShown, type State } from "./status-words";
import { takeTurns } from "./turns";

// A list of bookings as a table (.csv). Every booking system names its columns differently, and few
// say how, so the columns are guessed from their headings and from what is in them, shown, and can be
// put right by the owner or their assistant. What can be read two ways is asked about, a row that
// cannot be read is named, and a column nobody has a use for is named as well: "Repeats" is one of
// those until somebody looks at it, and then nine lessons out of ten were missing.

export const CSV_FIELDS = [
  "start", "startTime", "end", "endTime", "duration", "wholeDay", "weekday", "repeats",
  "name", "firstName", "lastName", "email", "phone", "people", "title",
  "room", "staff", "place", "status", "cancelled", "showAs", "id",
] as const;
export type CsvField = (typeof CSV_FIELDS)[number];
/** Which heading holds what. */
export type CsvColumns = Readonly<Partial<Record<CsvField, string>>>;

/** Headings seen in the wild, without spaces, signs and capitals. The first field that knows a heading gets it. */
const KNOWN: Readonly<Record<CsvField, readonly string[]>> = {
  start: [
    "start", "startdate", "startdatetime", "eventstart", "eventstarttime", "startsat", "bookingstart", "bookingstartdate", "appointmentdate", "visitdate", "lessondate", "sessiondate", "classdate", "eventdate", "date", "day", "dtstart", "from", "begin", "datetime",
    "bookingdate", "reservationdate",
    "beginn", "datum", "anfang", "von", "startdatum", "beginntam", "termin", "buchungsdatum", "reservierungsdatum", "tag", "datedebut", "debut", "fecha", "fechainicio", "inicio", "data", "datainizio", "inizio", "startdato",
  ],
  startTime: ["starttime", "time", "begintime", "bookingtime", "visittime", "reservationtime", "appointmenttime", "fromtime", "uhrzeit", "startzeit", "beginnzeit", "beginntum", "vonuhrzeit", "zeit", "heure", "heuredebut", "hora", "horainicio", "ora", "orainizio", "tijd", "starttijd"],
  end: ["end", "enddate", "enddatetime", "eventend", "eventendtime", "endsat", "bookingend", "bookingenddate", "dtend", "to", "until", "ende", "bis", "enddatum", "endetam", "datefin", "fin", "fechafin", "datafine", "fine", "einddatum"],
  endTime: ["endtime", "finishtime", "finish", "totime", "endzeit", "endeum", "endetum", "bisuhrzeit", "heurefin", "horafin", "orafine", "eindtijd"],
  duration: ["duration", "durationminutes", "durationmin", "durationmins", "durationhours", "durationhrs", "length", "lengthmin", "lengthmins", "lengthminutes", "minutes", "hours", "dauer", "dauermin", "dauerinminuten", "dauerinstunden", "dauerstunden", "stunden", "duree", "duracion", "durata", "duur"],
  wholeDay: ["alldayevent", "allday", "ganztagig", "ganztagigesereignis", "ganztägig", "ganztägigesereignis", "journeeentiere"],
  weekday: ["weekday", "dayofweek", "wochentag", "joursemaine", "jourdelasemaine", "diadelasemana", "giornodellasettimana", "weekdag"],
  repeats: ["repeats", "repeat", "repeating", "recurrence", "recurring", "recurrencepattern", "frequency", "wiederholung", "wiederholungen", "wiederholt", "turnus", "rhythmus", "serie", "häufigkeit", "recurrence", "frequence", "repeticion", "frecuencia", "ricorrenza", "frequenza", "herhaling"],
  name: ["name", "fullname", "customer", "customername", "client", "clientname", "guest", "guestname", "invitee", "inviteename", "attendee", "attendeename", "bookedby", "bookername", "patient", "patientname", "member", "membername", "player", "student", "studentname", "pupil", "hirer", "requiredattendees", "kunde", "kundin", "kundenname", "gast", "gastname", "teilnehmer", "mitglied", "schüler", "mieter", "gebuchtvon", "nom", "nomclient", "nombre", "cliente"],
  firstName: ["firstname", "inviteefirstname", "guestfirstname", "customerfirstname", "clientfirstname", "vorname", "prenom", "givenname", "voornaam"],
  lastName: ["lastname", "inviteelastname", "guestlastname", "customerlastname", "clientlastname", "nachname", "surname", "familyname", "nomdefamille", "apellido", "apellidos", "cognome", "achternaam"],
  email: ["email", "emailaddress", "inviteeemail", "customeremail", "guestemail", "clientemail", "attendeeemail", "memberemail", "mail", "emailadresse", "courriel", "correo", "correoelectronico"],
  phone: ["phone", "phonenumber", "mobile", "mobilenumber", "mobilephone", "telephone", "customerphone", "guestphone", "clientphone", "textremindernumber", "telefon", "telefonnummer", "handy", "mobil", "tel", "telefono", "portable"],
  people: ["partysize", "covers", "guests", "people", "size", "numberofguests", "numberofpeople", "players", "attendees", "headcount", "pax", "personen", "anzahlpersonen", "gaste", "gäste", "couverts", "personnes", "personas", "comensales"],
  title: ["title", "subject", "summary", "event", "eventname", "eventtype", "eventtypename", "service", "servicename", "appointmenttype", "type", "class", "classname", "course", "activity", "treatment", "betreff", "titel", "leistung", "terminart", "terminbetreff", "kurs", "behandlung", "veranstaltung", "anlass", "sujet", "motif", "asunto", "servicio", "oggetto"],
  room: ["room", "rooms", "roomname", "resource", "resources", "resourcename", "court", "courtname", "courts", "table", "tablename", "tablenumber", "tables", "seat", "seats", "space", "spaces", "spacename", "facility", "hall", "pitch", "lane", "studio", "calendar", "calendarname", "equipment", "unit", "raum", "räume", "platz", "plätze", "halle", "saal", "tisch", "tische", "tischnummer", "bahn", "ressource", "ressourcen", "kalender", "salle", "terrain", "agenda", "sala", "pista", "mesa", "tavolo", "campo", "zaal", "tafel", "baan"],
  staff: ["staff", "staffname", "staffmember", "employee", "provider", "practitioner", "trainer", "coach", "instructor", "teacher", "tutor", "photographer", "host", "hostname", "username", "teammember", "therapist", "stylist", "mitarbeiter", "behandler", "arzt", "lehrer", "lehrerin", "lehrkraft", "dozent", "fotograf", "kursleiter", "praticien", "professeur", "empleado", "profesor", "operatore", "insegnante"],
  place: ["location", "venue", "site", "branch", "ort", "standort", "filiale", "lieu", "lugar", "luogo", "locatie"],
  status: ["status", "bookingstatus", "appointmentstatus", "reservationstatus", "state", "attendance", "buchungsstatus", "terminstatus", "statut", "estado", "stato"],
  cancelled: ["canceled", "cancelled", "iscanceled", "iscancelled", "storniert", "abgesagt", "annule", "cancelado"],
  showAs: ["showtimeas", "zeitspannezeigenals", "anzeigenals"],
  id: ["id", "uid", "bookingid", "bookingref", "bookingreference", "reference", "ref", "confirmationnumber", "reservationid", "appointmentid", "eventid", "eventuuid", "buchungsnummer", "buchungsid", "terminid", "terminnr", "buchungsnr"],
};
/** Headings that say the booking begins then. Any other date may just as well be the day it was made. */
const SAYS_START = ["start", "startdate", "startdatetime", "eventstart", "eventstarttime", "startsat", "bookingstart", "bookingstartdate", "appointmentdate", "visitdate", "lessondate", "sessiondate", "classdate", "eventdate", "dtstart", "from", "begin", "beginn", "anfang", "von", "startdatum", "beginntam", "datedebut", "debut", "fechainicio", "inicio", "datainizio", "inizio", "startdato"];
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

/** What a column that no field knows can still turn out to be. */
export const OTHER_USES = ["end", "duration", "repeats", "status"] as const;
export type OtherUse = (typeof OTHER_USES)[number];
/** "leave out": rows that say something there about a time, a repetition or a status are named and not copied. */
export type OtherColumn = "ignore" | "leave out" | OtherUse;
export type RepeatAnswer = Pattern | "once" | "leave out";
export const END_DATE_ANSWERS = ["weekly", "every two weeks", "daily", "through", "leave out"] as const;
export type EndDateAnswer = (typeof END_DATE_ANSWERS)[number];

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
  /** What becomes of each column that is not used. */
  readonly others?: Readonly<Record<string, OtherColumn>>;
  /** Whether a booking with this status takes its time. */
  readonly words?: Readonly<Record<string, "taken" | "gone">>;
  /** What each text about repeating means. */
  readonly repeats?: Readonly<Record<string, RepeatAnswer>>;
  /** What an end date weeks after the start day means, where a row has a time of day. */
  readonly endDate?: EndDateAnswer;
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
export interface UnusedColumn {
  readonly heading: string;
  readonly example: string;
  /** What in it could change when or how often a booking is, or null for a column that is only named. */
  readonly looksLike: "time" | "repeats" | "status" | null;
  readonly uses: readonly OtherUse[];
}
export type CsvAsk =
  | { readonly ask: "columns" }
  | { readonly ask: "length" }
  /** Several columns hold dates. `example` as it stands in the first row. */
  | { readonly ask: "start_column"; readonly options: readonly { readonly heading: string; readonly example: string }[] }
  | { readonly ask: "length_unit"; readonly heading: string; readonly example: string }
  /** `example` as it stands in the file, and both ways to read it. */
  | { readonly ask: "day_first"; readonly example: string; readonly dayFirst: string; readonly monthFirst: string }
  | { readonly ask: "unused"; readonly columns: readonly UnusedColumn[] }
  | { readonly ask: "words"; readonly words: readonly { readonly word: string; readonly heading: string; readonly example: string; readonly count: number }[] }
  /** `ends` as the rows say it, or null where they don't. */
  | { readonly ask: "repeats"; readonly texts: readonly { readonly text: string; readonly guess: Pattern | null; readonly example: string; readonly count: number; readonly ends: string | null }[] }
  | { readonly ask: "end_date"; readonly heading: string; readonly example: string; readonly from: string; readonly to: string; readonly count: number };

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
  /** What stands above the headings: a title, a period. */
  readonly above: readonly string[];
}

const filledIn = (cells: readonly string[]): string => cells.map(collapseDisplayText).filter(Boolean).join(" ");

function tableOf({ name, text }: CsvFile): Table | null {
  // Excel writes the separator into a first line of its own, and doesn't show it.
  const lineEnd = text.indexOf("\n");
  const body = text.slice(0, 4).toLowerCase() === "sep=" && lineEnd > 0 ? text.slice(lineEnd + 1) : text;
  const { data } = Papa.parse<string[]>(body);
  const rows = data.map((cells, i): Row => ({ cells, file: name, number: i + 1 })).filter(({ cells }) => cells.some((c) => c.trim() !== ""));
  // Reports often start with a title and a date range, so the headings are the row that names most columns.
  const known = rows.slice(0, 12).map(({ cells }) => Object.keys(guessColumns(cells.map((c) => c.trim()))).length);
  const top = known.indexOf(Math.max(...known));
  const seen = new Map<string, number>();
  // Two columns of the same name are two columns.
  const headings = (rows[top]?.cells ?? []).map((h, i) => {
    const heading = collapseDisplayText(h) || `Column ${i + 1}`;
    const times = (seen.get(heading) ?? 0) + 1;
    seen.set(heading, times);
    return times === 1 ? heading : `${heading} (${times})`;
  });
  return headings.length >= 2 ? { headings, rows: rows.slice(top + 1), above: rows.slice(0, top).map(({ cells }) => filledIn(cells)) } : null;
}

const DAY_MS = 86_400_000;
const dayOf = (wall: number): number => wall - (wall % DAY_MS);
const sayDay = (wall: number) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" }).format(wall);
const short = (text: string): string => (text.length > 60 ? `${text.slice(0, 60)}…` : text);

/** Null where it is no number of people. An empty cell and a dash say nothing, and nothing is 0. */
const countIn = (text: string): number | null => {
  const value = text === "-" ? 0 : Number(text);
  return Number.isInteger(value) && value >= 0 ? value : null;
};

const looksLike = (cell: string): UnusedColumn["looksLike"] => {
  if (soundsRepeating(cell)) return "repeats";
  if (mayBeGone(cell)) return "status";
  const length = durationOf(cell);
  return mentionsTime(cell) || mentionsLength(cell) || weekdaysIn(cell) !== null || rangeIn(cell) !== null || (length !== null && "minutes" in length) ? "time" : null;
};
const isOdd = (heading: string, cell: string): boolean => cell !== "" && !OTHER_DATES.includes(letters(heading)) && looksLike(cell) !== null;

/** Which column holds what, going by the headings and by what stands under them. */
async function settleColumns({ headings, rows }: Pick<Table, "headings" | "rows">, choices: CsvChoices, turn: () => Promise<void>): Promise<{ columns: CsvColumns; ask: CsvAsk | null }> {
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
  const isDate = async (heading: string) => (await holds(heading, DAYS)) || (await holds(heading, MOMENTS));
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
  const whole = async (heading: string | undefined) => (heading !== undefined && (await holds(heading, MOMENTS)) ? heading : undefined);
  const start = chosen ?? candidates[0] ?? (await whole(guess.startTime)) ?? guess.start;
  const end = guess.end ?? (await whole(guess.endTime));
  const others = Object.entries({ ...guess, ...(end !== undefined && { end }) }).filter(([field, heading]) => field !== "start" && heading !== start && !(field === "endTime" && heading === end));
  // "Date, From, To": the column that would be the start holds a time alone.
  const [time] = guess.startTime === undefined || guess.startTime === start ? await only(meant.filter((h) => h !== start && !others.some(([, o]) => o === h)), isTime) : [];
  const columns: Partial<Record<CsvField, string>> = { ...Object.fromEntries(others), ...(start !== undefined && { start }), ...(time !== undefined && { startTime: time }) };
  // "Attendees" can be how many come, or who.
  if (columns.people !== undefined && under(columns.people).filter((v) => countIn(v) === null).length > under(columns.people).length / 2) delete columns.people;
  // Some columns are told by what is in them, whatever they are called.
  const byContent: readonly (readonly [CsvField, (cell: string) => boolean])[] = [
    ["weekday", (cell) => weekdaysIn(cell) !== null],
    ["repeats", (cell) => isOnce(cell) || soundsRepeating(cell)],
    ["status", isStatus],
  ];
  for (const [field, fits] of byContent) {
    if (columns[field] !== undefined) continue;
    const free = headings.filter((h) => !Object.values(columns).includes(h));
    const found = free.find((h) => {
      const values = under(h).filter((v) => !(field === "repeats" && isOnce(v)));
      return values.length > 0 && values.filter(fits).length > values.length / 2;
    });
    if (found !== undefined) columns[field] = found;
  }
  return { columns, ask: null };
}

/** When a row is, as the clock on the wall shows it, or as the moments the file itself gives. */
interface Span {
  readonly start: number;
  readonly end: number;
  readonly wholeDay: boolean;
  readonly isInstant: boolean;
  /** Its end date, where that is days after the booking would be over. Then `end` is that of a single day. */
  readonly until: { readonly day: number; readonly end: number } | null;
  /** What is odd about it and doesn't change its time. */
  readonly odd: Pick<Unsure, "problem" | "said"> | null;
}
/** Why a row could not be read, and the day it is on if that much is clear. */
type Problem = Pick<Unsure, "problem" | "said"> & { readonly day: number | null };

export interface CsvOptions {
  readonly window: Window;
  readonly zone: string;
  readonly choices?: CsvChoices;
  /** A newer export of a table that was read before. What is new in it is named and no longer asked. */
  readonly again?: boolean;
}

export async function readCsv(files: readonly CsvFile[], { window, zone, choices = {}, again = false }: CsvOptions): Promise<Read<CsvReading>> {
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
  const settled = await settleColumns({ headings, rows }, choices, turn);
  const { others = {} } = choices;
  const isUse = (answer: OtherColumn | undefined): answer is OtherUse => OTHER_USES.some((use) => use === answer);
  const given = headings.flatMap((heading) => {
    const answer = others[heading];
    return isUse(answer) && settled.columns[answer] === undefined ? [[answer, heading] as const] : [];
  });
  const columns: CsvColumns = { ...settled.columns, ...Object.fromEntries(given) };
  /** For a column that is still not used. Of two that were both called the end, one is, and says so again. */
  const answerFor = (heading: string) => {
    const answer = others[heading];
    return isUse(answer) ? undefined : answer;
  };
  const at = new Map(CSV_FIELDS.map((field) => [field, headings.indexOf(columns[field] ?? "")]));
  const cell = (row: Row, field: CsvField): string => collapseDisplayText(row.cells[at.get(field) ?? -1] ?? "");
  const has = (field: CsvField) => (at.get(field) ?? -1) >= 0;
  const values = (field: CsvField) => rows.map((r) => cell(r, field));
  const several = files.length > 1;
  const hasRooms = columns.room !== undefined || several;
  const asking = (asks: readonly CsvAsk[]): Read<CsvReading> => ({
    ok: true,
    value: { entries: [], leftOut: { cancelled: [], free: [] }, unsure: [], notUsed: [], unknownZones: [], zone: null, name: null, headings, columns, asks, readWith: choices, hasRooms },
  });
  if (settled.ask) return asking([settled.ask]);

  // Every column that says something and is not used for anything.
  const unused: UnusedColumn[] = [];
  for (const [i, heading] of headings.entries()) {
    if (Object.values(columns).includes(heading)) continue;
    await turn();
    const cells = [...new Set(rows.map((r) => collapseDisplayText(r.cells[i] ?? "")))].filter((v) => v !== "");
    const [first] = cells;
    if (first === undefined) continue;
    const odd = cells.slice(0, 2_000).find((v) => isOdd(heading, v));
    const like = odd === undefined ? null : looksLike(odd);
    const uses = ({ time: ["end", "duration"], repeats: ["repeats"], status: ["status"] } as const)[like ?? "time"];
    unused.push({ heading, example: short(odd ?? first), looksLike: like, uses: like === null ? [] : uses.filter((use) => columns[use] === undefined && !(use === "end" && has("endTime"))) });
  }

  const starts = values("start");
  const asDay = await waysToRead(starts, DAYS, turn);
  const ways = asDay.length > 0 ? asDay : await waysToRead(starts, MOMENTS, turn);
  const [startWay, otherWay] = ways.length > 1 && choices.dayFirst !== undefined ? ways.filter((w) => w.kind === "format" && isDayFirst(w) === choices.dayFirst) : ways;
  if (!startWay) return asking([{ ask: "columns" }]);
  if (otherWay && startWay.kind === "format" && otherWay.kind === "format") {
    const [day, month] = isDayFirst(startWay) ? [startWay, otherWay] : [otherWay, startWay];
    const example = starts.find((v) => v !== "" && readAs(day, v) !== readAs(month, v)) ?? "";
    return asking([{ ask: "day_first", example, dayFirst: sayDay(readAs(day, example) ?? 0), monthFirst: sayDay(readAs(month, example) ?? 0) }]);
  }
  const wholeDates = startWay.kind === "format" && asDay.length > 0;

  /** The end column is written as the start column is, so the same order of day and month holds. */
  const wayOf = async (written: readonly string[], formats: readonly string[]): Promise<Written | undefined> => {
    const found = await waysToRead(written, formats, turn);
    const sameOrder = startWay.kind === "format" ? isDayFirst(startWay) : true;
    return found.find((w) => w.kind === "instants" || isDayFirst(w) === sameOrder) ?? found[0];
  };
  // "09:00-10:00" in the column of the start is both times.
  const ranges = new Map([...new Set(values("startTime"))].flatMap((v) => {
    const range = rangeIn(v);
    return range ? [[v, range]] : [];
  }));
  const startTimeIn = (row: Row): string => ranges.get(cell(row, "startTime"))?.[0] ?? cell(row, "startTime");
  const startTimeWay = await wayOf(rows.map(startTimeIn), TIMES);
  const endDayWay = await wayOf(values("end"), DAYS);
  const endWay = endDayWay ?? (await wayOf(values("end"), MOMENTS));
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
  const lasts = endWay !== undefined && (endDayWay === undefined || endTimeWay !== undefined || !startTimeWay);
  const asks: CsvAsk[] = [
    ...(unused.some((u) => answerFor(u.heading) === undefined) ? [{ ask: "unused", columns: unused.filter((u) => answerFor(u.heading) === undefined) } as const] : []),
    ...(bareExample && lengthUnit === undefined ? [{ ask: "length_unit", heading: columns.duration ?? "", example: bareExample.text } as const] : []),
    ...(!lasts && !endTimeWay && !has("duration") && choices.lengthMinutes === undefined && !(wholeDates && !startTimeWay) ? [{ ask: "length" } as const] : []),
  ];
  // Which columns there are decides what is asked about the rows.
  if (asks.length > 0 && !again) return asking(asks);

  const clock = (wall: number): number => Temporal.Instant.fromEpochMilliseconds(wall).toZonedDateTimeISO("UTC").toPlainDateTime().toZonedDateTime(zone).epochMilliseconds;
  const wallOf = (instant: number): number => Temporal.Instant.fromEpochMilliseconds(instant).toZonedDateTimeISO(zone).toPlainDateTime().toZonedDateTime("UTC").epochMilliseconds;
  const readDay = (way: Written | undefined, value: string): number | null => readBy(way, wholeDates ? DAYS : MOMENTS, value);
  const readEnd = (value: string): number | null => (endWay ? readBy(endWay, endDayWay ? DAYS : MOMENTS, value) : null);
  const readTime = (way: Written | undefined, value: string): number | null => {
    const wall = readBy(way, TIMES, value);
    return wall === null ? null : wall % DAY_MS;
  };

  const spanOf = (row: Row): Span | Problem => {
    const [startCell, startTimeCell, endCell, endTimeCell, lengthCell] = [cell(row, "start"), startTimeIn(row), cell(row, "end"), endTimeIn(row), cell(row, "duration")];
    if (startCell === "") return { problem: "has no date", said: null, day: null };
    const startValue = readDay(startWay, startCell);
    if (startValue === null) return { problem: "has a date we cannot read", said: startCell, day: null };
    const startWall = startWay.kind === "instants" ? wallOf(startValue) : startValue;
    const day = dayOf(startWall);
    const no = (problem: string, said: string | null = null): Problem => ({ problem, said, day });
    if (row.cells.slice(headings.length).some((c) => c.trim() !== "")) return no("has more cells than the table has headings", filledIn(row.cells.slice(headings.length)));

    const startTime = readTime(startTimeWay, startTimeCell);
    const flag = cell(row, "wholeDay");
    const lengthSaysDay = WHOLE_DAY.includes(lengthCell.toLowerCase()) || WHOLE_DAY.includes(startTimeCell.toLowerCase());
    const flagged = YES.includes(flag.toLowerCase()) || WHOLE_DAY.includes(flag.toLowerCase()) || lengthSaysDay;
    if (!flagged && !NO.includes(flag.toLowerCase())) return no("says something about whole days that we cannot read", flag);
    if (!flagged && startTimeCell !== "" && startTime === null) return no("has a start time we cannot read", startTimeCell);
    if (!flagged && wholeDates && startTimeWay && startTime === null) return no("has no start time");
    const wholeDay = flagged || (wholeDates && startTime === null);

    const endValue = readEnd(endCell);
    const endTime = readTime(endTimeWay, endTimeCell);
    if (endCell !== "" && endValue === null && !(endTimeField === "end" && endTime !== null)) return no("has an end we cannot read", endCell);
    if (endTimeCell !== "" && endTime === null && !flagged) return no("has an end we cannot read", endTimeCell);
    const length = lengthSaysDay ? null : (lengths.get(lengthCell) ?? null);
    if (lengthCell !== "" && length === null && !lengthSaysDay) return no("has a length we cannot read", lengthCell);
    if (length !== null && "bare" in length && lengthUnit === undefined) return no("has a length that could be minutes or hours", lengthCell);
    const minutes = length === null ? null : "minutes" in length ? length.minutes : length.bare * (lengthUnit === "hours" ? 60 : 1);
    const lasting = minutes === null ? null : Math.round(minutes * 60_000);
    const plain = { isInstant: false, until: null, odd: null };

    if (wholeDay) {
      const endWall = endValue === null ? null : endWay?.kind === "instants" ? wallOf(endValue) : endValue;
      const isDays = lasting !== null && lasting % DAY_MS === 0;
      const lastDay = endWall === null ? day + (isDays ? lasting - DAY_MS : 0) : dayOf(endWall);
      if (lastDay < day) return no("ends before it begins");
      // A table writes the last day itself. One that ends at midnight writes the day after, as iCalendar does.
      const next = lastDay > day && (endTime === 0 || (endDayWay === undefined && endWall !== null && endWall % DAY_MS === 0));
      const odd = lasting !== null && !isDays ? { problem: "has a length and no start time, so the whole day stays taken", said: lengthCell } : null;
      return { ...plain, start: day, end: next ? lastDay : lastDay + DAY_MS, wholeDay, odd };
    }

    if (startWay.kind === "instants" && endValue !== null && endWay?.kind === "instants" && endValue - startValue <= DAY_MS) return { ...plain, start: startValue, end: endValue, wholeDay, isInstant: true };
    const start = startWall + (wholeDates ? (startTime ?? 0) : 0);
    const endWall = endValue === null ? null : endWay?.kind === "instants" ? wallOf(endValue) : endValue;
    const endDay = endWall === null ? null : dayOf(endWall);
    const atEnd = endWall !== null && endDayWay === undefined ? endWall % DAY_MS : endTime;
    /** The end if it were over by the next morning. */
    const soon = atEnd === null ? null : day + atEnd > start ? day + atEnd : day + DAY_MS + atEnd;
    const alone = lasting !== null ? start + lasting : (soon ?? (choices.lengthMinutes === undefined ? null : start + choices.lengthMinutes * 60_000));
    if (endDay === null) {
      if (alone === null) return no("has no end and no length");
      const end = soon ?? alone;
      return { ...plain, start, end, wholeDay, odd: soon !== null && lasting !== null && soon !== alone ? { problem: "has a length that does not fit its end, so it goes by the end", said: lengthCell } : null };
    }
    if (endDay < day) return no("ends before it begins");
    const through = atEnd === null ? null : endDay + atEnd;
    if (through !== null && through - start <= DAY_MS) {
      if (through <= start) return no("ends before it begins");
      return { ...plain, start, end: through, wholeDay, odd: lasting !== null && alone !== through ? { problem: "has a length that does not fit its end, so it goes by the end", said: lengthCell } : null };
    }
    if (alone === null && endDay === day) return no("has no end and no length");
    if (alone !== null && dayOf(alone - 1) >= endDay) return { ...plain, start, end: alone, wholeDay };
    const fallback = alone ?? start + DAY_MS;
    return { ...plain, start, end: fallback, wholeDay, until: { day: endDay, end: through ?? endDay + (dayOf(fallback) === day ? fallback - day : DAY_MS) } };
  };
  const checked = (span: Span | Problem): Span | Problem => {
    if ("problem" in span) return span;
    const day = span.isInstant ? dayOf(wallOf(span.start)) : dayOf(span.start);
    if (span.end <= span.start) return { problem: "ends before it begins", said: null, day };
    return span.end - span.start > MAX_ENTRY_MS ? { problem: "lasts longer than a year", said: null, day } : span;
  };

  /** Two texts that differ only in their date mean the same. */
  const repeatIn = (row: Row) => {
    const text = cell(row, "repeats");
    if (isOnce(text)) return null;
    const dated = dayWithin(text, startWay);
    return { text: (dated?.rest ?? text).toLowerCase(), last: dated?.day ?? null, isUnclear: dated !== null && dated.day === null, weekdays: weekdaysWithin(dated?.rest ?? text), times: timesIn(dated?.rest ?? text) };
  };
  /** A cancellation is often noted as the day it was made, and those are all one word. */
  const wordIn = (text: string): string => (readBy(undefined, [...DAYS, ...MOMENTS], text) !== null || instantOf(text) !== null ? "a date" : text.toLowerCase());
  const { words = {} } = choices;
  /** What a row's columns say about its time, and the words nobody but the owner can place. */
  const stateIn = (row: Row): { readonly state: State; readonly unknown: readonly { readonly word: string; readonly heading: string }[] } => {
    const flag = cell(row, "cancelled");
    const said: readonly (readonly [State | null, string, string | undefined])[] = [
      [stateOf(cell(row, "status")), cell(row, "status"), columns.status],
      [stateShown(cell(row, "showAs")), cell(row, "showAs"), columns.showAs],
      [NO.includes(flag.toLowerCase()) ? "taken" : YES.includes(flag.toLowerCase()) ? "gone" : null, flag, columns.cancelled],
    ];
    const states = said.map(([state, text]) => state ?? words[wordIn(text)] ?? null);
    const state = (["gone", "free", "unconfirmed"] as const).find((s) => states.includes(s)) ?? "taken";
    return { state, unknown: state === "gone" || state === "free" ? [] : said.flatMap(([, text, heading = ""], i) => (states[i] === null ? [{ word: wordIn(text), heading }] : [])) };
  };

  // First every row is read, because what is odd about some of them is asked in one go.
  const today = dayOf(wallOf(window.now));
  const place = (row: Row): string => `${row.file === null || !several ? "" : `${row.file}, `}row ${row.number}`;
  const whoIn = (row: Row): string | null => cell(row, "name") || [cell(row, "firstName"), cell(row, "lastName")].filter(Boolean).join(" ") || cell(row, "email") || null;
  const calledIn = (row: Row): string => `${whoIn(row) ?? (cell(row, "title") || "a booking")} (${place(row)})`;
  type RowRead = { readonly row: Row; readonly span: Span | Problem; readonly repeat: ReturnType<typeof repeatIn> } & ReturnType<typeof stateIn>;
  const read: RowRead[] = [];
  for (const row of rows) {
    await turn();
    read.push({ row, span: checked(spanOf(row)), repeat: repeatIn(row), ...stateIn(row) });
  }
  const { repeats = {}, endDate } = choices;
  /** The last day it can be on: a row that repeats goes on after its first. */
  const lastDayOf = ({ span, repeat }: RowRead): number | null => {
    if ("problem" in span) return span.day;
    const own = dayOf(span.isInstant ? wallOf(span.end) : span.end);
    const answer = repeat ? repeats[repeat.text] : "once";
    if (repeat && answer !== "once") return repeat.last ?? span.until?.day ?? Infinity;
    return span.until?.day ?? own;
  };
  const isOver = (r: RowRead): boolean => (lastDayOf(r) ?? Infinity) < today - ("problem" in r.span ? 2 * DAY_MS : 0);
  const current = read.filter((r) => r.state !== "gone" && r.state !== "free" && !("problem" in r.span) && !isOver(r));
  const isStretched = (r: RowRead): boolean => !("problem" in r.span) && r.span.until !== null && (r.repeat === null || repeats[r.repeat.text] === "once");
  if (!again) {
    const newWords = Map.groupBy(current.flatMap((r) => r.unknown.map((u) => ({ ...u, r }))), (u) => u.word);
    const newTexts = Map.groupBy(current.flatMap((r) => (r.repeat && repeats[r.repeat.text] === undefined ? [{ repeat: r.repeat, r }] : [])), (t) => t.repeat.text);
    const stretched = endDate === undefined ? current.filter(isStretched) : [];
    const [long] = stretched;
    const rowAsks: CsvAsk[] = [
      ...(newWords.size > 0 ? [{ ask: "words", words: [...newWords].map(([word, list]) => ({ word, heading: list[0]?.heading ?? "", example: list[0] ? calledIn(list[0].r.row) : "", count: list.length })) } as const] : []),
      ...(newTexts.size > 0
        ? [
            {
              ask: "repeats",
              texts: [...newTexts].map(([text, list]) => {
                const [first] = list;
                const last = first?.repeat.last ?? (first && !("problem" in first.r.span) ? first.r.span.until?.day : null) ?? null;
                return { text, guess: guessPattern(text), example: first ? `${calledIn(first.r.row)}: ${cell(first.r.row, "repeats")}` : "", count: list.length, ends: last !== null ? sayDay(last) : first?.repeat.times ? `${first.repeat.times} times` : null };
              }),
            } as const,
          ]
        : []),
      ...(long && !("problem" in long.span) ? [{ ask: "end_date", heading: columns.end ?? "", example: calledIn(long.row), from: sayDay(long.span.start), to: sayDay(long.span.until?.day ?? 0), count: stretched.length } as const] : []),
    ];
    if (rowAsks.length > 0) return asking(rowAsks);
  }

  const found: SourceEntry[] = [];
  const unsure: Unsure[] = tables.flatMap(({ file, table }) => (table && table.rows.length > 0 ? [] : [{ what: `The file “${short(file.name ?? "")}”`, at: null, problem: "has no bookings in it", said: null, copied: false, room: null }]));
  const left: { cancelled: Mention[]; free: Mention[] } = { cancelled: [], free: [] };
  if (again) {
    // Rows that say something new in such a column are named one by one below.
    unused.filter((u) => answerFor(u.heading) === undefined && u.looksLike === null).forEach((u) => unsure.push({ what: `The column “${u.heading}”`, at: null, problem: "is new, and we don’t use it", said: u.example, copied: true, room: null }));
  }
  const watched = unused.flatMap(({ heading }) => {
    const answer = answerFor(heading) ?? (again ? "name" : "ignore");
    return answer === "ignore" ? [] : [{ heading, i: headings.indexOf(heading), leavesOut: answer === "leave out" }];
  });
  // Lines in one cell are several rooms, and would be one after this.
  const lines = (row: Row, field: Exclude<LabelKind, "calendar">) => (row.cells[at.get(field) ?? -1] ?? "").split("\n").map(collapseDisplayText).filter(Boolean);
  const limit = dayOf(wallOf(window.until));

  for (const r of read) {
    await turn();
    const { row, span, repeat, state, unknown } = r;
    const name = whoIn(row);
    const title = cell(row, "title") || null;
    const roomNames = columns.room === undefined && several && row.file !== null ? [row.file] : lines(row, "room");
    const room = roomNames.join(", ") || null;
    if ("problem" in span) {
      if (!isOver(r) && state !== "gone") {
        const written = [cell(row, "start"), cell(row, "startTime"), name ?? title].filter(Boolean).join(", ") || filledIn(row.cells);
        unsure.push({ what: `${place(row)}: ${short(written)}`, at: null, problem: span.problem, said: span.said === null ? null : short(span.said), copied: false, room, day: span.day === null ? null : clock(span.day) });
      }
      continue;
    }
    const when = (from: number, to: number): When => (span.isInstant ? { start: from, end: to, wholeDay: false } : { start: clock(from), end: clock(to), wholeDay: span.wholeDay });
    const first = when(span.start, span.end);
    const mention: Mention = { what: calledIn(row), at: first };
    if (state === "gone" || state === "free") {
      if (!isOver(r)) left[state === "gone" ? "cancelled" : "free"].push(mention);
      continue;
    }
    const doubt = (problem: string, said: string | null, copied: boolean, about: Mention = mention) => {
      if (!isOver(r)) unsure.push({ ...about, problem, said: said === null ? null : short(said), copied, room });
    };

    const oddCell = watched.map((w) => ({ ...w, said: collapseDisplayText(row.cells[w.i] ?? "") })).filter((w) => isOdd(w.heading, w.said));
    const reason = oddCell.find((w) => w.leavesOut);
    if (reason) {
      doubt(`says something under “${reason.heading}”`, reason.said, false);
      continue;
    }

    const weekdayCell = cell(row, "weekday");
    const named = weekdaysIn(weekdayCell);
    const startWall = span.isInstant ? wallOf(span.start) : span.start;
    const endWall = span.isInstant ? wallOf(span.end) : span.end;
    const firstDay = dayOf(startWall);
    const answer = repeat ? repeats[repeat.text] : "once";
    const pattern = answer === "once" && span.until !== null ? endDate : answer;
    if (pattern === undefined) {
      doubt(repeat ? "repeats in a way that is new here" : "has an end date long after its start", repeat ? cell(row, "repeats") : cell(row, "end"), false);
      continue;
    }
    if (pattern === "leave out") {
      doubt(repeat && answer !== "once" ? "repeats" : "has an end date long after its start", repeat && answer !== "once" ? cell(row, "repeats") : cell(row, "end"), false);
      continue;
    }
    const isSeries = pattern !== "once" && pattern !== "through";
    if (isSeries && repeat?.isUnclear) {
      doubt("repeats until a date that can be read two ways", cell(row, "repeats"), false);
      continue;
    }
    if (weekdayCell !== "" && named === null) {
      doubt("has a weekday we cannot read", weekdayCell, !isSeries);
      if (isSeries) continue;
    }
    if (named !== null && !isSeries && !named.includes(new Date(firstDay).getUTCDay())) doubt("has a weekday that does not fit its date, so it goes by the date", weekdayCell, true);

    const times = ((): When[] => {
      if (pattern === "once") return [first];
      if (pattern === "through") return [when(span.start, span.until?.end ?? span.end)];
      const last = Math.min(repeat?.last ?? span.until?.day ?? Infinity, limit);
      const all = daysOf(pattern, firstDay, last, repeat?.times ? firstDay : dayOf(window.from), named ?? repeat?.weekdays ?? null);
      // Each on the clock of its own day, so that nine o'clock stays nine o'clock in summer.
      return (repeat?.times ? all.slice(0, repeat.times) : all).map((day) => ({ start: clock(startWall + day - firstDay), end: clock(endWall + day - firstDay), wholeDay: span.wholeDay }));
    })().filter((t): t is When & { end: number } => t.end !== null && t.end > window.from);
    const next = times.find((t) => (t.end ?? 0) > window.now);
    if (isSeries && times.length === 0) {
      doubt("repeats, but there is no such day before its end", repeat ? cell(row, "repeats") : cell(row, "end"), false);
      continue;
    }
    const about: Mention = next ? { what: mention.what, at: next } : mention;
    if (span.odd && next) doubt(span.odd.problem, span.odd.said, true, about);
    for (const { word, heading } of next ? unknown : []) doubt(`has a word under “${heading}” that is new here, so its time stays taken`, word, true, about);
    for (const w of next ? oddCell : []) doubt(`says something under “${w.heading}”, which we don’t use`, w.said, true, about);
    const people = countIn(cell(row, "people"));
    if (people === null && next) doubt("has a number of people we cannot read", cell(row, "people"), true, about);

    const labels = Object.fromEntries(Object.entries({ room: roomNames, staff: lines(row, "staff"), place: lines(row, "place") }).filter(([, names]) => names.length > 0));
    const id = cell(row, "id");
    // A booking keeps its number in the next export. Without one it is known by what the row says.
    const uid = id ? `id ${id}` : JSON.stringify([first.start, first.end, name, cell(row, "email") || null, title, labels]);
    for (const t of times) {
      if (t.end === null) continue;
      found.push({ uid, start: t.start, end: t.end, wholeDay: t.wholeDay, series: isSeries, unconfirmed: state === "unconfirmed", title, name, email: cell(row, "email") || null, phone: cell(row, "phone") || null, people: people || null, labels });
    }
    if (found.length > MAX_ENTRIES) return { ok: false, error: TOO_MANY };
  }
  const above = filled.flatMap((t) => t.above);
  const notUsed: NotUsed[] = [
    ...(above.length > 0 ? [{ what: above.length === 1 ? "The line above the table" : `The ${above.length} lines above the table`, example: short(above.join(" / ")) }] : []),
    ...unused.filter((u) => answerFor(u.heading) === "ignore").map((u) => ({ what: `The column “${u.heading}”`, example: u.example })),
  ];
  return {
    ok: true,
    value: {
      entries: eachItsOwn(found),
      leftOut: left,
      unsure,
      notUsed,
      unknownZones: [],
      zone: null,
      name: null,
      headings,
      columns,
      asks: [],
      readWith: { ...choices, columns, ...(startWay.kind === "format" && isNumbered(startWay) && { dayFirst: isDayFirst(startWay) }), lengthUnit },
      hasRooms,
    },
  };
}

const WHOLE_DAY = ["ganztägig", "ganztags", "ganzer tag", "den ganzen tag", "all day", "all-day", "allday", "whole day", "full day", "toute la journée", "journée entière", "todo el día", "tutto il giorno", "hele dag"];

/** Rows with the same number at the same time, or that say the same, are as many places as there are rows. In an order that a newer export keeps. */
function eachItsOwn(entries: readonly SourceEntry[]): SourceEntry[] {
  const said = (e: SourceEntry) => JSON.stringify([e.labels, e.name, e.title]);
  return [...Map.groupBy(entries, (e) => JSON.stringify([e.uid, e.start, e.end])).values()].flatMap((same) =>
    same.length === 1 ? same : [...same].sort((a, b) => (said(a) < said(b) ? -1 : said(a) > said(b) ? 1 : 0)).map((e, i) => (i === 0 ? e : { ...e, uid: `${e.uid} ${i + 1}` }))
  );
}
