/** RFC 5545 (iCalendar) serializer: deltat spans as a subscribable feed, and one booking as a file.
 *  deltat Spans are half-open [start, end) in Unix ms, and RFC 5545 §3.8.2.2 defines DTEND as
 *  non-inclusive, so `end` maps to DTEND directly, with no ±1s adjustment (a classic importer bug). */

export interface IcsEvent {
  uid: string;
  start: number;
  end: number;
  summary: string;
  /** Whole days, as the days they are and not as a time: the first, and the one after the last, as 2027-01-05. */
  days?: { readonly first: string; readonly after: string };
  location?: string;
  description?: string;
}

const pad = (n: number) => String(n).padStart(2, "0");

export function formatUtc(ms: number): string {
  const d = new Date(ms);
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  );
}

function escapeText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    // Some readers take a lone CR for the end of a line, and what follows would be a line of its own.
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
}

const encoder = new TextEncoder();

/** Fold a content line to <=75 octets per RFC 5545 §3.1; continuation lines begin with a space.
 *  Measured in UTF-8 octets over whole code points so a multibyte char is never split. */
function fold(line: string): string {
  if (encoder.encode(line).length <= 75) return line;
  const lines: string[] = [];
  let current = "";
  let used = 0;
  for (const ch of line) {
    const size = encoder.encode(ch).length;
    if (used + size > 75) {
      lines.push(current);
      current = " ";
      used = 1;
    }
    current += ch;
    used += size;
  }
  lines.push(current);
  return lines.join("\r\n");
}

export function renderCalendar(opts: {
  name: string;
  description?: string;
  /** The clock of the place. The times are in UTC either way. */
  zone?: string;
  events: readonly IcsEvent[];
  now?: number;
}): string {
  const now = opts.now ?? Date.now();
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//open-deltat//deltat//EN",
    "CALSCALE:GREGORIAN",
    `X-WR-CALNAME:${escapeText(opts.name)}`,
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
    "X-PUBLISHED-TTL:PT1H",
  ];
  if (opts.description) lines.push(`X-WR-CALDESC:${escapeText(opts.description)}`);
  if (opts.zone) lines.push(`X-WR-TIMEZONE:${opts.zone}`);

  lines.push(...opts.events.filter((e) => e.end > e.start).flatMap((e) => eventLines(e, now, ["STATUS:CONFIRMED"])), "END:VCALENDAR");
  return written(lines);
}

const written = (lines: readonly string[]) => lines.map(fold).join("\r\n") + "\r\n";

const eventLines = (e: IcsEvent, now: number, status: readonly string[]) => [
  "BEGIN:VEVENT",
  `UID:${e.uid}`,
  `DTSTAMP:${formatUtc(now)}`,
  ...(e.days
    ? [`DTSTART;VALUE=DATE:${e.days.first.replaceAll("-", "")}`, `DTEND;VALUE=DATE:${e.days.after.replaceAll("-", "")}`]
    : [`DTSTART:${formatUtc(e.start)}`, `DTEND:${formatUtc(e.end)}`]),
  `SUMMARY:${escapeText(e.summary)}`,
  ...(e.location ? [`LOCATION:${escapeText(e.location)}`] : []),
  ...(e.description ? [`DESCRIPTION:${escapeText(e.description)}`] : []),
  "TRANSP:OPAQUE",
  ...status,
  "END:VEVENT",
];

/**
 * One booking as a file for the guest's own calendar: to put it in, or, cancelled, to take the entry
 * with the same uid out again. `organizer` is the address a message comes from; RFC 5546 wants one for
 * a cancellation, and there is none where no messages go out.
 */
export function renderBooking(event: IcsEvent, opts: { cancelled: boolean; organizer: string | null; now?: number }): string {
  const status = opts.cancelled ? ["SEQUENCE:1", "STATUS:CANCELLED"] : ["SEQUENCE:0", "STATUS:CONFIRMED"];
  return written([
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//open-deltat//deltat//EN",
    "CALSCALE:GREGORIAN",
    `METHOD:${opts.cancelled ? "CANCEL" : "PUBLISH"}`,
    ...eventLines(event, opts.now ?? Date.now(), [...(opts.organizer ? [`ORGANIZER:mailto:${opts.organizer}`] : []), ...status]),
    "END:VCALENDAR",
  ]);
}
