import { createHash } from "node:crypto";
import ICAL from "ical.js";
import { RRuleTemporal } from "rrule-temporal";
import { collapseDisplayText } from "../display-text";
import { MAX_ENTRIES, MAX_ENTRY_MS, TOO_MANY, Temporal, isPlace, isWholeDays, type FreeEntry, type LabelKind, type Mention, type NotUsed, type Read, type Reading, type SourceEntry, type Unsure, type When, type Window } from "./source";
import { takeTurns } from "./turns";
import { instantAt, wallAt, zoneOf, type Observance, type Zone, type ZoneDefinition } from "./zones";

// An iCalendar file (.ics) as a list of taken times. ical.js reads the format; rrule-temporal writes
// repeating entries out. ical.js could do that too, but some rules send it into an endless loop (a
// daily rule on 31 February), and one such file would stop the site for everybody.

type Property = [name: string, params: Record<string, string | string[]>, type: string, ...values: unknown[]];
type Component = [name: string, properties: Property[], components: Component[]];
type RuleData = Parameters<typeof ICAL.Recur.fromData>[0];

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

/** Why an entry could not be copied, in words that go on after its title. */
class NotUnderstood extends Error {
  constructor(
    problem: string,
    /** What stands there. */
    readonly said: string | null = null
  ) {
    super(problem);
  }
}

/** A moment as the file writes it: a day, or a time on some clock. */
type Moment = { readonly day: string } | { readonly wall: string; readonly zone: Zone };

const instantOf = (moment: Moment, zone: string): number =>
  "day" in moment ? Temporal.PlainDate.from(moment.day).toZonedDateTime(zone).epochMilliseconds : instantAt(moment.wall, moment.zone);

interface Clock {
  /** For whole days, and for times written without a zone. */
  readonly zone: string;
  readonly zoneNamed: (tzid: string) => Zone | null;
  readonly unknown: Set<string>;
}

function momentsOf(property: Property, clock: Clock): Moment[] {
  const [, , type, ...values] = property;
  const tzid = param(property, "tzid");
  return values.flatMap((value): Moment[] => {
    // A period is a start with an end or a length, and only the start is asked for here.
    const written = Array.isArray(value) ? value[0] : value;
    if (typeof written !== "string") return [];
    if (type === "date") return [{ day: written }];
    if (written.endsWith("Z")) return [{ wall: written.slice(0, -1), zone: "UTC" }];
    const zone = tzid === null ? clock.zone : clock.zoneNamed(tzid);
    if (zone === null) {
      clock.unknown.add(tzid ?? "");
      throw new NotUnderstood("is in a time zone we don’t know", `${written.replace("T", " ").slice(0, 16)} ${tzid}`);
    }
    return [{ wall: written, zone }];
  });
}

const momentIn = (event: Component, name: string, clock: Clock): Moment | undefined => {
  const property = first(event, name);
  return property && momentsOf(property, clock)[0];
};

const DAY_MS = 86_400_000;

/** How long it lasts, in days for whole days and in ms otherwise; null when the file doesn't say, or says no time at all. */
type Length = { readonly days: number } | { readonly ms: number };
const lengthMs = (length: Length): number => ("ms" in length ? length.ms : length.days * DAY_MS);

function lengthOf(event: Component, start: Moment, clock: Clock): Length | null {
  const end = momentIn(event, "dtend", clock);
  const duration = textIn(event, "duration");
  const length = ((): Length | null => {
    if ("day" in start) {
      if (end && "day" in end) return { days: Temporal.PlainDate.from(start.day).until(Temporal.PlainDate.from(end.day)).days };
      return { days: duration ? Math.max(1, Math.round(Temporal.Duration.from(duration).total({ unit: "days", relativeTo: start.day }))) : 1 };
    }
    if (end) return { ms: instantOf(end, clock.zone) - instantOf(start, clock.zone) };
    if (!duration) return null;
    // Days go by the calendar, hours by the clock that never changes.
    const { weeks, days, hours, minutes, seconds } = Temporal.Duration.from(duration);
    const day = Temporal.PlainDateTime.from(start.wall).add({ weeks, days }).toString();
    return { ms: instantAt(day, start.zone) + ((hours * 60 + minutes) * 60 + seconds) * 1_000 - instantAt(start.wall, start.zone) };
  })();
  if (length === null || lengthMs(length) === 0) return null;
  if (lengthMs(length) < 0) throw new NotUnderstood("ends before it begins");
  if (lengthMs(length) > MAX_ENTRY_MS) throw new NotUnderstood("lasts longer than a year");
  return length;
}

const compact = (written: string): string => written.replaceAll("-", "").replaceAll(":", "");
const ruleText = (rule: unknown): string => ICAL.Recur.fromData(rule as RuleData).toString();
const untilOf = (rule: unknown): string | null => {
  const { until }: { until?: unknown } = Object(rule);
  return typeof until === "string" ? until : null;
};

/** More often than every hour for a year is no booking, and writing it out would keep everybody else waiting. */
const MOST_REPEATS = 10_000;
/** A rule can list every second of the day. That is known before it is worked out, which takes seconds. */
const MOST_TIMES_A_DAY = 96;
const timesListed = (rule: unknown): number => {
  const { byhour, byminute, bysecond }: { byhour?: unknown; byminute?: unknown; bysecond?: unknown } = Object(rule);
  return [byhour, byminute, bysecond].reduce<number>((n, list) => n * (Array.isArray(list) ? list.length : 1), 1);
};

/** Every start of a repeating entry in the window, as the moments the file would have written. */
function repeats(event: Component, start: Moment, clock: Clock, window: Window, length: number): Moment[] {
  // Whole days, and times on a clock only the file knows, are counted on a clock without changes and then read as what they are.
  const own = "day" in start || typeof start.zone !== "string" ? start : null;
  const zone = "wall" in start && typeof start.zone === "string" ? start.zone : "UTC";
  const dtstart = "day" in start ? `${compact(start.day)}T000000` : compact(start.wall);
  // A day on each side, because those are counted by another clock than the window.
  const [after, before] = [new Date(window.from - length - DAY_MS), new Date(window.until + DAY_MS)];
  const ruled = all(event, "rrule").flatMap(([, , , rule]) => {
    if (timesListed(rule) > MOST_TIMES_A_DAY) throw new NotUnderstood("repeats more often than a booking does");
    const until = untilOf(rule);
    // The library wants the end of a rule in UTC, which many calendars write in their own time.
    const end = ((): string | null => {
      if (until === null || !until.includes("T") || "day" in start) return null;
      if (own) return until.endsWith("Z") ? `${wallAt(Date.parse(until), start.zone).toString({ smallestUnit: "second" })}Z` : `${until}Z`;
      return until.endsWith("Z") ? null : Temporal.Instant.fromEpochMilliseconds(instantAt(until, start.zone)).toString({ smallestUnit: "second" });
    })();
    const shifted = end === null ? rule : { ...Object(rule), until: end };
    const dates = ((): readonly { toPlainDate(): { toString(): string }; toPlainDateTime(): { toString(): string } }[] => {
      try {
        return new RRuleTemporal({ rruleString: `DTSTART;TZID=${zone}:${dtstart}\nRRULE:${ruleText(shifted)}`, maxIterations: 50_000 }).between(after, before, true);
      } catch {
        throw new NotUnderstood("repeats in a way we cannot work out");
      }
    })();
    if (dates.length > MOST_REPEATS) throw new NotUnderstood("repeats more often than a booking does");
    return dates.map((z): Moment => ("day" in start ? { day: z.toPlainDate().toString() } : { wall: z.toPlainDateTime().toString(), zone: start.zone }));
  });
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
  const email = addressOf(guest);
  const invited = attendees.filter(isRoom).map((room) => param(room, "cn") ?? addressOf(room));
  const named = all(event, "resources").flatMap(([, , , ...values]) => values.map(textOf));
  const labels: Record<LabelKind, readonly (string | null)[]> = {
    room: invited.length > 0 ? invited : named,
    calendar: [calendar],
    staff: [],
    place: [textIn(event, "location")],
  };
  return {
    title: textIn(event, "summary"),
    name: (guest && param(guest, "cn")) ?? email,
    email,
    phone: null,
    people: null,
    labels: Object.fromEntries(
      Object.entries(labels).flatMap(([kind, names]) => {
        const given = [...new Set(names.filter((n) => n !== null))];
        return given.length > 0 ? [[kind, given]] : [];
      })
    ) as SourceEntry["labels"],
  };
}

const sequenceOf = (event: Component): number => Number(first(event, "sequence")?.[3] ?? 0);

/** Everything that makes it another booking than one with the same UID. */
const TIMES = ["dtstart", "dtend", "duration", "rrule", "rdate", "exdate"];
const contentOf = (event: Component): string => JSON.stringify([...TIMES, "summary", "location", "attendee"].map((name) => all(event, name)));

/** Known by what it says and not by its UID, which some calendars write anew each time: one that was changed is one its owner has not seen. */
const freeIdOf = (event: Component, calendar: string | null): string => {
  const { title, labels } = detailsOf(event, calendar);
  return createHash("sha256").update(JSON.stringify([TIMES.map((name) => all(event, name)), title, labels])).digest("hex").slice(0, 12);
};

interface Occurrence extends When {
  readonly event: Component;
  readonly end: number;
  readonly series: boolean;
}

/** What was changed about one date of a repeating entry, or about that date and all later ones. */
interface Change {
  readonly event: Component;
  readonly date: number;
  readonly from: Moment;
  readonly to: Moment;
  /** Null where the change doesn't say, and then it is as long as the others. */
  readonly length: Length | null;
  readonly later: boolean;
}

function changeOf(event: Component, clock: Clock): Change {
  const property = first(event, "recurrence-id");
  const from = property && momentsOf(property, clock)[0];
  const to = momentIn(event, "dtstart", clock);
  if (!property || !from || !to) throw new NotUnderstood("has no start on one of its dates");
  return { event, from, to, date: instantOf(from, clock.zone), length: lengthOf(event, to, clock), later: param(property, "range")?.toUpperCase() === "THISANDFUTURE" };
}

/** Of several versions of the same date the newest: the highest SEQUENCE, then the last written. */
const newestOf = (changes: readonly Change[]): Change[] =>
  [...Map.groupBy(changes, (c) => `${c.date} ${c.later}`).values()]
    .map((versions) => versions.reduce((best, c) => (sequenceOf(c.event) >= sequenceOf(best.event) ? c : best)))
    .sort((a, b) => a.date - b.date);

/** The moment as far from `moment` as `change` was moved from its own date. */
function movedAlong(moment: Moment, { from, to }: Change): Moment {
  if ("day" in moment || "day" in from || "day" in to) {
    if (!("day" in moment && "day" in from && "day" in to)) throw new NotUnderstood("changes between whole days and times part of the way");
    return { day: Temporal.PlainDate.from(moment.day).add(Temporal.PlainDate.from(from.day).until(to.day)).toString() };
  }
  const local = (m: { wall: string; zone: Zone }) => wallAt(instantAt(m.wall, m.zone), moment.zone);
  return { wall: Temporal.PlainDateTime.from(moment.wall).add(local(from).until(local(to))).toString(), zone: moment.zone };
}

const isRepeated = (event: Component): boolean => first(event, "rrule") !== undefined || first(event, "rdate") !== undefined;

interface Understood {
  readonly occurrences: readonly Occurrence[];
  readonly noEnd: readonly Occurrence[];
}

/** One entry with everything that was changed about single dates of it. Changes to dates it does not have are left out unless `strays`. */
function occurrencesOf(master: Component | null, changes: readonly Change[], strays: boolean, clock: Clock, window: Window): Understood {
  const occurrences: Occurrence[] = [];
  const noEnd: Occurrence[] = [];
  const put = (event: Component, moment: Moment, length: Length | null) => {
    const start = instantOf(moment, clock.zone);
    const end =
      length === null ? start : "days" in length && "day" in moment ? instantOf({ day: Temporal.PlainDate.from(moment.day).add({ days: length.days }).toString() }, clock.zone) : start + lengthMs(length);
    (length === null ? noEnd : occurrences).push({ event, start, end, wholeDay: "day" in moment, series });
  };
  const series = master !== null && isRepeated(master);

  const begins = master && momentIn(master, "dtstart", clock);
  if (master && !begins) throw new NotUnderstood("has no start");
  const usual = master && begins ? lengthOf(master, begins, clock) : null;
  const single = changes.filter((c) => !c.later);
  const later = changes.filter((c) => c.later);

  const moments = master && begins ? repeats(master, begins, clock, window, usual ? lengthMs(usual) : 0) : [];
  // Dates taken out by a day alone (EXDATE;VALUE=DATE) also take out a time on that day.
  const excluded = master ? all(master, "exdate").flatMap((p) => momentsOf(p, clock)) : [];
  const outAt = new Set([...excluded.map((m) => instantOf(m, clock.zone)), ...single.map((c) => c.date)]);
  const outOn = new Set(excluded.flatMap((m) => ("day" in m ? [m.day] : [])));
  const dayOf = (at: number) => wallAt(at, clock.zone).toPlainDate().toString();
  const dates = new Map(moments.map((m) => [instantOf(m, clock.zone), m]));
  for (const [at, moment] of dates) {
    if (outAt.has(at) || (outOn.size > 0 && outOn.has(dayOf(at)))) continue;
    const change = later.findLast((c) => c.date <= at);
    if (!change || !master) {
      if (master) put(master, moment, usual);
      continue;
    }
    put(change.event, movedAlong(moment, change), change.length ?? usual);
  }
  for (const { event, date, to, length, later: andLater } of strays ? changes : []) {
    // The dates of the series have it already.
    if (!(andLater && dates.has(date))) put(event, to, length ?? usual);
  }
  return { occurrences, noEnd };
}

const NOT_ICS = "That is not a calendar file we can read. Export it again as an .ics file.";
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

const NO_TITLE = "an entry without a title";
const titleOf = (event: Component): string => textIn(event, "summary") ?? NO_TITLE;

interface Group {
  readonly entries: readonly SourceEntry[];
  readonly cancelled: readonly Mention[];
  readonly free: readonly FreeEntry[];
  readonly unsure: readonly Unsure[];
}

/** Everything the file has under one UID. */
function readGroup(uid: string, events: readonly Component[], cancelsAll: boolean, label: string | null, clock: Clock, window: Window): Group {
  const isChange = (e: Component) => first(e, "recurrence-id") !== undefined;
  const masters = events.filter((e) => !isChange(e));
  // Versions of one entry differ in SEQUENCE, and the highest counts. With the same one they are
  // different bookings of a system that gives them all the same UID, unless they say the same.
  const newest = Math.max(...masters.map(sequenceOf));
  const current = [...new Map(masters.filter((e) => sequenceOf(e) === newest).map((e) => [contentOf(e), e])).values()];
  const same = new Set(current.map(contentOf));
  const older = masters.filter((e) => sequenceOf(e) !== newest && !same.has(contentOf(e)));

  const unsure: Unsure[] = [];
  const roomOf = (event: Component): string | null => textIn(event, "resources") ?? textIn(event, "location");
  const whenIfKnown = (event: Component): When | null => {
    try {
      const start = momentIn(event, "dtstart", clock);
      return start ? { start: instantOf(start, clock.zone), end: null, wholeDay: "day" in start } : null;
    } catch {
      return null;
    }
  };
  const attempt = <T>(event: Component, work: () => T): T | null => {
    try {
      return work();
    } catch (err) {
      const { message: problem, said } = err instanceof NotUnderstood ? err : new NotUnderstood("could not be understood");
      const at = whenIfKnown(event);
      // What is over for good is nobody's concern. Something that repeats may not be.
      if (at === null || at.start > window.now || isRepeated(event)) unsure.push({ what: titleOf(event), at, problem, said, copied: false, room: roomOf(event) });
      return null;
    }
  };

  const changes = newestOf(events.filter(isChange).flatMap((event) => attempt(event, () => changeOf(event, clock)) ?? []));
  const read = current.flatMap((master, i) => attempt(master, () => occurrencesOf(master, changes, i === 0, clock, window)) ?? []);
  // Without the entry they belong to, or where that one is not understood, the changed dates still are taken.
  if (read.length === 0) read.push(occurrencesOf(null, changes, true, clock, window));

  const state = (o: Occurrence) => (cancelsAll ? "cancelled" : statusOf(o.event));
  const isAhead = (o: Occurrence) => o.end > window.now;
  const mention = ({ event, start, end, wholeDay }: Occurrence) => ({ what: titleOf(event), at: { start, end: end > start ? end : null, wholeDay } }) satisfies Mention;
  /** The next one of each, not every date it repeats on. */
  const nextOf = (occurrences: readonly Occurrence[]): Occurrence[] =>
    [...Map.groupBy(occurrences.filter(isAhead), (o) => o.event).values()].map((list) => list.reduce((a, b) => (b.start < a.start ? b : a)));

  const occurrences = read.flatMap((r) => r.occurrences).filter((o) => o.end > window.from);
  const taken = (o: Occurrence) => state(o) === "busy" || state(o) === "tentative";
  const entryOf = (o: Occurrence): SourceEntry => ({ uid, start: o.start, end: o.end, wholeDay: o.wholeDay, series: o.series, unconfirmed: state(o) === "tentative", ...detailsOf(o.event, label) });
  const free = Map.groupBy([...occurrences, ...read.flatMap((r) => r.noEnd)].filter((o) => state(o) === "free" && isAhead(o)), (o) => o.event);
  const replaced = older.flatMap((event) => {
    attempt(event, () => momentIn(event, "dtstart", clock));
    const at = whenIfKnown(event);
    return at !== null && at.start > window.now ? [{ what: titleOf(event), at, problem: "is there in two versions, and only the newer one was copied", said: null, copied: false, room: roomOf(event) }] : [];
  });
  return {
    entries: occurrences.filter(taken).map(entryOf),
    cancelled: nextOf(occurrences.filter((o) => state(o) === "cancelled")).map(mention),
    free: [...free].flatMap(([event, dates]) =>
      nextOf(dates).map(
        (next): FreeEntry => ({
          ...mention(next),
          id: freeIdOf(event, label),
          room: roomOf(event),
          // Closed, a day is closed as a whole, also where the old calendar has it as a time from midnight to midnight.
          days: dates.filter((o) => o.wholeDay || isWholeDays(o, clock.zone)).map((o) => ({ ...entryOf(o), wholeDay: true })),
        })
      )
    ),
    unsure: [
      ...unsure,
      ...replaced,
      ...nextOf(read.flatMap((r) => r.noEnd).filter(taken)).map((o) => ({ ...mention(o), problem: `has no end${o.series ? ", and it repeats" : ""}`, said: null, copied: false, room: roomOf(o.event) })),
    ],
  };
}

/** What an entry can say beside its time, its title and who is coming. The copy goes without it, and its owner should know. */
const LEFT_BEHIND: Readonly<Record<string, string>> = {
  description: "The descriptions",
  comment: "The comments",
  categories: "The categories",
  attach: "The attached files",
};
const LEFT_BEHIND_PARTS: Readonly<Record<string, string>> = { vtodo: "The tasks", vjournal: "The journal entries", vavailability: "The opening hours" };

function notUsedIn(calendars: readonly Component[], now: number): NotUsed[] {
  const parts = calendars.flatMap(([, , all]) => all);
  // What is written on past entries is of no use to anybody here, and says how much there is only roughly.
  const events = parts.filter(([n]) => n === "vevent").filter((e) => first(e, "rrule") || Date.parse(textIn(e, "dtstart") ?? "") > now - DAY_MS);
  const counted = (what: string, found: readonly (string | null)[]): NotUsed[] => {
    const said = found.filter((t) => t !== null);
    const [example] = said;
    return example === undefined ? [] : [{ what: `${what} (${said.length.toLocaleString("en")})`, example: example.length > 60 ? `${example.slice(0, 60)}…` : example }];
  };
  return [
    ...Object.entries(LEFT_BEHIND).flatMap(([name, what]) => counted(what, events.map((e) => textIn(e, name)))),
    ...counted("Everybody invited but the first", events.map((e) => all(e, "attendee").filter((p) => !ROOMS.includes(param(p, "cutype")?.toUpperCase() ?? "") && addressOf(p) !== addressOf(first(e, "organizer")))[1]).map((p) => (p ? (param(p, "cn") ?? addressOf(p)) : null))),
    ...Object.entries(LEFT_BEHIND_PARTS).flatMap(([name, what]) => counted(what, parts.filter(([n]) => n === name).map(titleOf))),
  ];
}

/** Some servers hand out only when somebody is busy, in a form of its own (VFREEBUSY). */
const busyBlocks = (calendar: Component): Unsure[] =>
  calendar[2]
    .filter((part) => part[0] === "vfreebusy" && all(part, "freebusy").length > 0)
    .map((part) => ({ what: "Times marked as busy", at: null, problem: "are in a form we don’t read", said: `${all(part, "freebusy").length} of them`, copied: false, room: null }));

/** The file's own time zones, with the parts their clock changes are made of. */
function definitionsIn(calendar: Component): ZoneDefinition[] {
  const msOf = (offset: string): number => {
    const [hours = 0, minutes = 0, seconds = 0] = offset.slice(1).split(":").map(Number);
    return (offset.startsWith("-") ? -1 : 1) * ((hours * 60 + minutes) * 60 + seconds) * 1_000;
  };
  /** Until the end of that day: the rule is worked out by another clock than its end is written in. */
  const generous = (rule: unknown): unknown => {
    const until = untilOf(rule);
    return until === null ? rule : { ...Object(rule), until: `${Temporal.PlainDate.from(until.slice(0, 10)).add({ days: 1 }).toString()}T00:00:00Z` };
  };
  return calendar[2]
    .filter(([n]) => n === "vtimezone")
    .map((zone) => {
      const observances = zone[2].flatMap((part): Observance[] => {
        const [start, before, after] = ["dtstart", "tzoffsetfrom", "tzoffsetto"].map((name) => textIn(part, name));
        if (!start || !before || !after) return [];
        const extra = all(part, "rdate").flatMap(([, , , ...values]) => values.filter((v) => typeof v === "string"));
        return [{ start, before: msOf(before), after: msOf(after), rules: all(part, "rrule").map(([, , , rule]) => ruleText(generous(rule))), extra }];
      });
      return { tzid: textIn(zone, "tzid") ?? "", location: textIn(zone, "x-lic-location"), observances };
    });
}

/** The place the calendar itself is in: as it says, or else where most of its entries are. */
function homeOf(calendar: Component, zoneNamed: Clock["zoneNamed"]): string | null {
  const place = (tzid: string | null): string | null => {
    const zone = tzid === null ? null : zoneNamed(tzid);
    return typeof zone === "string" && isPlace(zone) ? zone : null;
  };
  const named = place(textIn(calendar, "x-wr-timezone"));
  if (named !== null) return named;
  const zones = calendar[2].filter(([n]) => n === "vevent").flatMap((e) => {
    const start = first(e, "dtstart");
    return (start && param(start, "tzid")) ?? [];
  });
  const [most] = [...Map.groupBy(zones, (z) => z)].sort(([, a], [, b]) => b.length - a.length);
  return most ? place(most[0]) : null;
}

export interface IcsOptions {
  readonly window: Window;
  /** The clock the owner chose for times the file gives none for. */
  readonly zone?: string | null;
  /** The one to use when neither they nor the file say. */
  readonly fallback: string;
  /** What the owner said the file's own names of time zones mean. */
  readonly zoneNames?: Readonly<Record<string, string>>;
  /** Names the file, when it came with others. */
  readonly calendarName?: string | null;
}

export async function readIcs(text: string, { window, zone = null, fallback, zoneNames = {}, calendarName = null }: IcsOptions): Promise<Read<Reading>> {
  const parsed = parse(text);
  if (!parsed.ok) return parsed;
  const calendars = parsed.value.map((calendar) => {
    const definitions = definitionsIn(calendar);
    const known = new Map<string, Zone | null>(Object.entries(zoneNames));
    const zoneNamed = (tzid: string): Zone | null => {
      const before = known.get(tzid);
      if (before !== undefined) return before;
      const found = zoneOf(tzid, definitions, window);
      known.set(tzid, found);
      return found;
    };
    const home = homeOf(calendar, zoneNamed);
    const clock: Clock = { zone: zone ?? home ?? fallback, zoneNamed, unknown: new Set() };
    return { calendar, home, clock, label: textIn(calendar, "x-wr-calname") ?? calendarName };
  });

  const groups: Group[] = [];
  const turn = takeTurns();
  let count = 0;
  for (const { calendar, clock, label } of calendars) {
    const cancelsAll = textIn(calendar, "method")?.toUpperCase() === "CANCEL";
    const events = calendar[2].filter(([n]) => n === "vevent");
    // An entry without a UID is known by what it says, because its place in the file changes with the
    // next export. Two that say the same are two.
    const seen = new Map<string, number>();
    const uidOf = (e: Component): string => {
      const uid = textIn(e, "uid");
      if (uid !== null) return uid;
      const said = contentOf(e);
      const times = (seen.get(said) ?? 0) + 1;
      seen.set(said, times);
      return times === 1 ? said : `${said} ${times}`;
    };
    for (const [uid, versions] of Map.groupBy(events, uidOf)) {
      const group = readGroup(uid, versions, cancelsAll, label, clock, window);
      // The same holiday in the calendars of two courts is two questions, so each says which court it is about.
      groups.push(label === null || (calendarName === null && calendars.length === 1) ? group : { ...group, free: group.free.map((f) => ({ ...f, room: f.room === null || f.room === label ? label : `${label}, ${f.room}` })) });
      count += group.entries.length + group.free.reduce((n, f) => n + f.days.length, 0);
      if (count > MAX_ENTRIES) return { ok: false, error: TOO_MANY };
      await turn();
    }
  }

  return {
    ok: true,
    value: {
      entries: groups.flatMap((g) => g.entries),
      free: groups.flatMap((g) => g.free),
      leftOut: { cancelled: groups.flatMap((g) => g.cancelled), over: [] },
      unsure: [...groups.flatMap((g) => g.unsure), ...calendars.flatMap(({ calendar }) => busyBlocks(calendar))],
      notUsed: notUsedIn(calendars.map((c) => c.calendar), window.now),
      unknownZones: [...new Set(calendars.flatMap((c) => [...c.clock.unknown]))],
      zone: calendars.map((c) => c.home).find((z) => z !== null) ?? null,
      name: calendars.map((c) => c.label).find((n) => n !== null) ?? null,
    },
  };
}
