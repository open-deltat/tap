import { findIana } from "windows-iana";
import { isZone } from "./source";

// Which place's clock an iCalendar file means. Google and Apple write place names (Europe/Berlin),
// Outlook writes Windows names (W. Europe Standard Time) or a zone somebody made up.

/** A file's own definition of a zone, reduced to what identifies it. */
export interface ZoneDefinition {
  readonly tzid: string;
  /** X-LIC-LOCATION, where the writer names the place. */
  readonly location: string | null;
}

/** The place whose clock `tzid` means, or null when nothing says so. */
export function placeOfZone(tzid: string, definitions: readonly ZoneDefinition[]): string | null {
  if (isZone(tzid)) return tzid;
  const location = definitions.find((d) => d.tzid === tzid)?.location;
  if (location && isZone(location)) return location;
  // Some writers put their own path in front: /citadel.org/20210210_1/Europe/Berlin
  const parts = tzid.split("/");
  const tail = [parts.slice(-3), parts.slice(-2)].map((p) => p.join("/")).find(isZone);
  if (tail) return tail;
  const [windows] = findIana(tzid);
  return windows && isZone(windows) ? windows : null;
}
