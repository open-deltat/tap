import { RRuleTemporal } from "rrule-temporal";
import type { Temporal as TemporalTypes } from "temporal-spec";
import { findIana } from "windows-iana";
import { Temporal, isPlace, isZone } from "./source";

// Which clock an iCalendar file means. Google and Apple write place names (Europe/Berlin), Outlook
// writes Windows names (W. Europe Standard Time) or a zone somebody made up. A made-up one comes with
// its own rules in the file, and those are used. A name with neither is asked about, never assumed:
// EST is New York in one file and Sydney in another.

/** A clock change as the file defines it. */
interface Shift {
  readonly at: number;
  readonly before: number;
  readonly after: number;
}
export interface OwnZone {
  readonly shifts: readonly Shift[];
}
/** A place, or the rules the file brings along. */
export type Zone = string | OwnZone;

/** One STANDARD or DAYLIGHT part of a file's own zone. */
export interface Observance {
  /** On the clock that is changed by it. */
  readonly start: string;
  readonly before: number;
  readonly after: number;
  /** As in RRULE, without the name. */
  readonly rules: readonly string[];
  readonly extra: readonly string[];
}

export interface ZoneDefinition {
  readonly tzid: string;
  /** X-LIC-LOCATION, where the writer names the place. */
  readonly location: string | null;
  readonly observances: readonly Observance[];
}

const YEAR = 366 * 86_400_000;
const msOf = (wall: string): number => Temporal.PlainDateTime.from(wall).toZonedDateTime("UTC").epochMilliseconds;

/** The file's own rules from `from` to `until`, or null where they are none we can follow. */
function ownZone(observances: readonly Observance[], { from, until }: { from: number; until: number }): OwnZone | null {
  // Clocks change by a yearly rule. Anything denser is no time zone.
  if (observances.length === 0 || observances.some((o) => o.rules.some((r) => !r.includes("FREQ=YEARLY")))) return null;
  try {
    const shifts = observances.flatMap(({ start, before, after, rules, extra }) => {
      const compact = start.replaceAll("-", "").replaceAll(":", "");
      const ruled = rules.flatMap((rule) =>
        new RRuleTemporal({ rruleString: `DTSTART;TZID=UTC:${compact}\nRRULE:${rule}` }).between(new Date(from - 2 * YEAR), new Date(until + YEAR), true).map((z) => z.epochMilliseconds)
      );
      return [...new Set([msOf(start), ...ruled, ...extra.map(msOf)])].map((wall): Shift => ({ at: wall - before, before, after }));
    });
    return { shifts: shifts.sort((a, b) => a.at - b.at) };
  } catch {
    return null;
  }
}

const UTC_NAMES = ["utc", "gmt", "z", "zulu"];

/** The clock `tzid` means, or null when nothing says so. */
export function zoneOf(tzid: string, definitions: readonly ZoneDefinition[], period: { from: number; until: number }): Zone | null {
  // A path is a place. A short name such as CET, EST or BST is not: several places call theirs so.
  if (tzid.includes("/") && isZone(tzid)) return tzid;
  const definition = definitions.find((d) => d.tzid === tzid);
  if (definition?.location && isPlace(definition.location)) return definition.location;
  // Some writers put their own path in front: /citadel.org/20210210_1/Europe/Berlin
  const parts = tzid.split("/");
  const tail = [parts.slice(-3), parts.slice(-2)].map((p) => p.join("/")).find(isPlace);
  if (tail) return tail;
  const [windows] = findIana(tzid);
  if (windows && isPlace(windows)) return windows;
  return (definition && ownZone(definition.observances, period)) ?? (UTC_NAMES.includes(tzid.toLowerCase()) ? "UTC" : null);
}

/** When it is that time on that clock. A time that a clock change skips or repeats is read as the clock before the change shows it. */
export function instantAt(wall: string, zone: Zone): number {
  if (typeof zone === "string") return Temporal.PlainDateTime.from(wall).toZonedDateTime(zone).epochMilliseconds;
  const local = msOf(wall);
  const last = zone.shifts.findLast((s) => local >= s.at + Math.max(s.before, s.after));
  return local - (last?.after ?? zone.shifts[0]?.before ?? 0);
}

/** What that clock shows then. */
export function wallAt(at: number, zone: Zone): TemporalTypes.PlainDateTime {
  const instant = Temporal.Instant.fromEpochMilliseconds(at);
  if (typeof zone === "string") return instant.toZonedDateTimeISO(zone).toPlainDateTime();
  const last = zone.shifts.findLast((s) => at >= s.at);
  return Temporal.Instant.fromEpochMilliseconds(at + (last?.after ?? zone.shifts[0]?.before ?? 0)).toZonedDateTimeISO("UTC").toPlainDateTime();
}
