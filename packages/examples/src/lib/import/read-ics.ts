import ICAL from "ical.js";
import { RRuleTemporal } from "rrule-temporal";
import { collapseDisplayText } from "../display-text";
import { MAX_ENTRIES, MAX_ENTRY_MS, TOO_MANY, Temporal, isPlace, type LabelKind, type Read, type Reading, type SourceEntry, type Window } from "./source";
import { takeTurns } from "./turns";
import { placeOfZone, type ZoneDefinition } from "./zones";

// An iCalendar file (.ics) as a list of taken times. ical.js reads the format; rrule-temporal writes
// repeating entries out. ical.js could do that too, but some rules send it into an endless loop (a
// daily rule on 31 February), and one such file would stop the site for everybody.

type Property = [name: string, params: Record<string, string | string[]>, type: string, ...values: unknown[]];
type Component = [name: string, properties: Property[], components: Component[]];

const textOf = (value: unknown): string | null => {
  const text = typeof value === "string" ? collapseDisplayText(value) : "";
  return text === "" ? null : text;
};
const all = ([, properties]: Component, name: string): Property[] => properties.filter(([n]) => n === name);
const first = (component: Component, name: string): Property | undefined => all(component, name)[0];
const textIn = (component: Component, name: string): string | null => textOf(first(component, name)?.[3]);
const param = (property: Property, name: string): string | null => {
  const value = property[1][name];
  return textOf(Array.isArray(value) ? value[0] : value);
};

/** A moment as the file writes it: a day, or a time on some clock. */
type Moment = { readonly day: string } | { readonly wall: string; readonly zone: string };

const instantOf = (moment: Moment, zone: string): number =>
  "day" in moment
    ? Temporal.PlainDate.from(moment.day).toZonedDateTime(zone).epochMilliseconds
    : Temporal.PlainDateTime.from(moment.wall).toZonedDateTime(moment.zone).epochMilliseconds;

interface Clock {
  /** For whole days, and for times written without a zone. */
  readonly zone: string;
  readonly definitions: readonly ZoneDefinition[];
  /** Zones nobody can place. Their times are read by the clock above. */
  readonly unknown: Set<string>;
}

function momentsOf(property: Property, clock: Clock): Moment[] {
  const [, , type, ...values] = property;
  const tzid = param(property, "tzid");
  const place = tzid === null ? clock.zone : placeOfZone(tzid, clock.definitions);
  if (place === null && tzid !== null) clock.unknown.add(tzid);
  return values.flatMap((value): Moment[] => {
    // A period is a start with an end or a length, and only the start is asked for here.
    const written = Array.isArray(value) ? value[0] : value;
    if (typeof written !== "string") return [];
    if (type === "date") return [{ day: written }];
    return [written.endsWith("Z") ? { wall: written.slice(0, -1), zone: "UTC" } : { wall: written, zone: place ?? clock.zone }];
  });
}

const DAY_MS = 86_400_000;

/** How long it lasts, in days for whole days and in ms otherwise; null when the file doesn't say. */
function lengthOf(event: Component, start: Moment, clock: Clock): { days: number } | { ms: number } | null {
  const endProperty = first(event, "dtend");
  const end = endProperty && momentsOf(endProperty, clock)[0];
  if ("day" in start) {
    if (end && "day" in end) return { days: Temporal.PlainDate.from(start.day).until(Temporal.PlainDate.from(end.day)).days };
    const duration = textIn(event, "duration");
    return { days: duration ? Math.max(1, Math.round(Temporal.Duration.from(duration).total({ unit: "days", relativeTo: start.day }))) : 1 };
  }
  if (end) return { ms: instantOf(end, clock.zone) - instantOf(start, clock.zone) };
  const duration = textIn(event, "duration");
  return duration ? { ms: Temporal.Duration.from(duration).total({ unit: "milliseconds", relativeTo: Temporal.PlainDateTime.from(start.wall).toZonedDateTime(start.zone) }) } : null;
}

const compact = (written: string): string => written.replaceAll("-", "").replaceAll(":", "");

/** Every start of a repeating entry in the window, as the moments the file would have written. */
function repeats(event: Component, start: Moment, clock: Clock, window: Window, lengthMs: number): Moment[] {
  // Whole days are counted on a clock without changes, then read as days again.
  const zone = "day" in start ? "UTC" : start.zone;
  const dtstart = "day" in start ? `${compact(start.day)}T000000` : compact(start.wall);
  // A day on each side, because a whole day is counted by another clock than the window.
  const [after, before] = [new Date(window.from - lengthMs - DAY_MS), new Date(window.until + DAY_MS)];
  const ruled = all(event, "rrule").flatMap(([, , , rule]) =>
    new RRuleTemporal({ rruleString: `DTSTART;TZID=${zone}:${dtstart}\nRRULE:${ICAL.Recur.fromData(rule as Parameters<typeof ICAL.Recur.fromData>[0]).toString()}`, maxIterations: 50_000 })
      .between(after, before, true)
      .map((z): Moment => ("day" in start ? { day: z.toPlainDate().toString() } : { wall: z.toPlainDateTime().toString(), zone }))
  );
  const extra = all(event, "rdate").flatMap((p) => momentsOf(p, clock));
  return [start, ...ruled, ...extra];
}

const statusOf = (event: Component): "cancelled" | "free" | "tentative" | "busy" => {
  const status = textIn(event, "status")?.toUpperCase();
  const outlook = textIn(event, "x-microsoft-cdo-busystatus")?.toUpperCase();
  if (status === "CANCELLED") return "cancelled";
  if (textIn(event, "transp")?.toUpperCase() === "TRANSPARENT" || outlook === "FREE") return "free";
  return status === "TENTATIVE" || outlook === "TENTATIVE" ? "tentative" : "busy";
};

const ROOMS = ["ROOM", "RESOURCE"];
const addressOf = (property: Property | undefined): string | null => {
  const value = textOf(property?.[3]);
  return value?.toLowerCase().startsWith("mailto:") ? value.slice("mailto:".length) : null;
};

/** Who and what, in the entry's own words. The description stays behind: it often holds more about people than a booking needs. */
function detailsOf(event: Component, calendar: string | null) {
  const attendees = all(event, "attendee");
  const isRoom = (p: Property) => ROOMS.includes(param(p, "cutype")?.toUpperCase() ?? "");
  const host = addressOf(first(event, "organizer"))?.toLowerCase();
  const guest = attendees.find((p) => !isRoom(p) && addressOf(p)?.toLowerCase() !== host);
  const room = attendees.find(isRoom);
  const email = addressOf(guest);
  const labels: Partial<Record<LabelKind, string | null>> = {
    room: (room && (param(room, "cn") ?? addressOf(room))) ?? textIn(event, "resources"),
    calendar,
    place: textIn(event, "location"),
  };
  return {
    title: textIn(event, "summary"),
    name: (guest && param(guest, "cn")) ?? email,
    email,
    phone: null,
    people: null,
    labels: Object.fromEntries(Object.entries(labels).filter(([, v]) => v)) as SourceEntry["labels"],
  };
}

/** The version of one entry that counts, where a file holds several: the highest SEQUENCE, then the last written. */
const latest = (events: readonly Component[]): Component | undefined => {
  const sequence = (e: Component) => Number(first(e, "sequence")?.[3] ?? 0);
  return events.reduce<Component | undefined>((best, e) => (best === undefined || sequence(e) >= sequence(best) ? e : best), undefined);
};

interface Occurrence {
  readonly event: Component;
  readonly start: number;
  readonly end: number;
  readonly wholeDay: boolean;
}

/** One entry with everything that was changed about single dates of it. */
function occurrencesOf(events: readonly Component[], clock: Clock, window: Window): { occurrences: Occurrence[]; noLength: boolean } {
  const isChange = (e: Component) => first(e, "recurrence-id") !== undefined;
  const master = latest(events.filter((e) => !isChange(e)));
  const at = (event: Component, name: string) => {
    const property = first(event, name);
    const moment = property && momentsOf(property, clock)[0];
    return moment === undefined ? null : instantOf(moment, clock.zone);
  };
  const changesByDate = Map.groupBy(events.filter(isChange), (e) => at(e, "recurrence-id"));
  const changes = [...changesByDate].flatMap(([date, versions]) => {
    const event = latest(versions);
    return event && date !== null ? [{ date, event }] : [];
  });

  const spans = (event: Component, repeating: boolean): Occurrence[] | "no length" => {
    const property = first(event, "dtstart");
    const start = property && momentsOf(property, clock)[0];
    if (!start) throw new Error("no start");
    const length = lengthOf(event, start, clock);
    if (length === null || ("ms" in length ? length.ms === 0 : length.days === 0)) return "no length";
    const lengthMs = "ms" in length ? length.ms : length.days * DAY_MS;
    if (lengthMs < 0 || lengthMs > MAX_ENTRY_MS) throw new Error("impossible length");
    const moments = repeating ? repeats(event, start, clock, window, lengthMs) : [start];
    const spanOf = (moment: Moment) => {
      const from = instantOf(moment, clock.zone);
      const end =
        "days" in length && "day" in moment
          ? instantOf({ day: Temporal.PlainDate.from(moment.day).add({ days: length.days }).toString() }, clock.zone)
          : from + lengthMs;
      return { event, start: from, end, wholeDay: "day" in moment };
    };
    return [...new Map(moments.map(spanOf).map((s) => [s.start, s])).values()];
  };

  const base = master ? spans(master, true) : [];
  const single = changes.map(({ event }) => spans(event, false));
  if (base === "no length") return { occurrences: single.flatMap((s) => (s === "no length" ? [] : s)), noLength: true };
  // Dates taken out by a day alone (EXDATE;VALUE=DATE) also take out a time on that day.
  const excluded = master ? all(master, "exdate").flatMap((p) => momentsOf(p, clock)) : [];
  const outAt = new Set([...excluded.map((m) => instantOf(m, clock.zone)), ...changes.map((c) => c.date)]);
  const outOn = new Set(excluded.flatMap((m) => ("day" in m ? [m.day] : [])));
  const dayOf = (at: number) => Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(clock.zone).toPlainDate().toString();
  const kept = base.filter((o) => !outAt.has(o.start) && !(outOn.size > 0 && outOn.has(dayOf(o.start))));
  return { occurrences: [...kept, ...single.flatMap((s) => (s === "no length" ? [] : s))], noLength: false };
}

const NOT_ICS = "That is not a calendar file we can read. Export it again as an .ics file, or as a CSV of your bookings.";
const CUT_OFF = "That calendar file is damaged or cut off, so nothing was read. Export it again.";

function parse(text: string): Read<Component[]> {
  if (!text.trimStart().toUpperCase().startsWith("BEGIN:VCALENDAR")) return { ok: false, error: NOT_ICS };
  try {
    const parsed: unknown = ICAL.parse(text);
    const list = (Array.isArray(parsed) && typeof parsed[0] === "string" ? [parsed] : parsed) as Component[];
    return { ok: true, value: list.filter(([name]) => name === "vcalendar") };
  } catch {
    // The parser's own message quotes the line it stopped at, which can hold somebody's name.
    return { ok: false, error: CUT_OFF };
  }
}

interface Group {
  readonly entries: readonly SourceEntry[];
  readonly cancelled: boolean;
  readonly free: boolean;
  readonly noLength: boolean;
  readonly unreadable: string | null;
}

function readGroup(uid: string, versions: readonly Component[], cancelsAll: boolean, label: string | null, clock: Clock, window: Window): Group {
  try {
    const { occurrences, noLength } = occurrencesOf(versions, clock, window);
    const stated = occurrences.filter((o) => o.end > window.from).map((o) => ({ ...o, status: cancelsAll ? "cancelled" : statusOf(o.event) }));
    const ahead = new Set(stated.filter((o) => o.end > window.now).map((o) => o.status));
    const entries = stated
      .filter((o) => o.status === "busy" || o.status === "tentative")
      .map((o): SourceEntry => ({ uid, start: o.start, end: o.end, wholeDay: o.wholeDay, unconfirmed: o.status === "tentative", ...detailsOf(o.event, label) }));
    return { entries, cancelled: ahead.has("cancelled"), free: ahead.has("free"), noLength, unreadable: null };
  } catch {
    const [entry] = versions;
    return { entries: [], cancelled: false, free: false, noLength: false, unreadable: (entry && textIn(entry, "summary")) ?? "an entry without a title" };
  }
}

/** The place the calendar itself is in: as it says, or else where most of its entries are. */
function homeOf(calendar: Component, definitions: readonly ZoneDefinition[]): string | null {
  const named = textIn(calendar, "x-wr-timezone");
  if (named !== null && isPlace(named)) return named;
  const zones = calendar[2].filter(([n]) => n === "vevent").flatMap((e) => {
    const start = first(e, "dtstart");
    const tzid = start ? param(start, "tzid") : null;
    return tzid === null ? [] : [tzid];
  });
  const [most] = [...Map.groupBy(zones, (z) => z)].sort(([, a], [, b]) => b.length - a.length);
  const place = most ? placeOfZone(most[0], definitions) : null;
  return place !== null && isPlace(place) ? place : null;
}

/**
 * `zone` is the clock the owner chose for times the file gives none for, and `fallback` the one to
 * use when neither they nor the file say. `calendarName` names the file, when it came with others.
 */
export async function readIcs(
  text: string,
  { window, zone = null, fallback, calendarName = null }: { window: Window; zone?: string | null; fallback: string; calendarName?: string | null }
): Promise<Read<Reading>> {
  const parsed = parse(text);
  if (!parsed.ok) return parsed;
  const calendars = parsed.value.map((calendar) => {
    const definitions = calendar[2].filter(([n]) => n === "vtimezone").map((z): ZoneDefinition => ({ tzid: textIn(z, "tzid") ?? "", location: textIn(z, "x-lic-location") }));
    const home = homeOf(calendar, definitions);
    const clock: Clock = { zone: zone ?? home ?? fallback, definitions, unknown: new Set() };
    return { calendar, home, clock, label: textIn(calendar, "x-wr-calname") ?? calendarName };
  });

  const groups: Group[] = [];
  const turn = takeTurns();
  let count = 0;
  for (const { calendar, clock, label } of calendars) {
    const cancelsAll = textIn(calendar, "method")?.toUpperCase() === "CANCEL";
    // An entry without a UID is known by what it says. Its place in the file changes with the next export.
    const uidOf = (e: Component) => textIn(e, "uid") ?? JSON.stringify([first(e, "dtstart"), first(e, "dtend"), textIn(e, "summary")]);
    for (const [uid, versions] of Map.groupBy(calendar[2].filter(([n]) => n === "vevent"), uidOf)) {
      const group = readGroup(uid, versions, cancelsAll, label, clock, window);
      groups.push(group);
      count += group.entries.length;
      if (count > MAX_ENTRIES) return { ok: false, error: TOO_MANY };
      await turn();
    }
  }

  const zoneNotes = calendars.flatMap(({ clock }) => [...clock.unknown].map((z) => `the time zone "${z.slice(0, 60)}", read as ${clock.zone}`));
  return {
    ok: true,
    value: {
      entries: groups.flatMap((g) => g.entries),
      leftOut: { cancelled: groups.filter((g) => g.cancelled).length, free: groups.filter((g) => g.free).length, noLength: groups.filter((g) => g.noLength).length },
      unreadable: [...groups.flatMap((g) => g.unreadable ?? []), ...zoneNotes],
      zone: calendars.map((c) => c.home).find((z) => z !== null) ?? null,
      name: calendars.map((c) => c.label).find((n) => n !== null) ?? null,
    },
  };
}
