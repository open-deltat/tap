import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ALLOWED_SLOT_MINUTES } from "../bookable-service";
import { WeeklyHours, fromWeek, toWeek } from "../calendars-mcp";
import { MAX_CAPACITY } from "../my-calendars";
import type { MeetingsCaller } from "../meetings-mcp";
import type { ImportService, ImportView, Source, Start } from "./import-service";
import { CSV_FIELDS } from "./read-csv";
import { LABEL_KINDS } from "./source";
import type { Ask, Choices, Summary } from "./understand";

// Bringing an old calendar over, for an assistant: the same service the page at /dashboard/import
// uses. Names and titles of bookings are never in an answer here. The owner sees them on their
// calendar; the assistant gets times and numbers, which is all it needs to help.

const ok = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });
const refused = (message: string) => ({
  content: [{ type: "text" as const, text: JSON.stringify({ error: "REFUSED", message }) }],
  isError: true,
});

export const IMPORT_INSTRUCTIONS =
  "When somebody already has a calendar or booking system elsewhere, bring it over with import_calendar instead of asking them to type it in again.";

/** As much as an assistant can sensibly pass as text. Larger files go through the page or a link. */
const MAX_TEXT = 1_000_000;
const SHOWN = 20;

const Opens = z
  .union([z.literal("now"), z.literal("later"), z.iso.date()])
  .describe(
    'When people can start booking here. Exactly one calendar should take bookings at a time. "now": the old one has stopped. "later": closed here until open_import. A day (YYYY-MM-DD, with a link only): the old one keeps taking bookings until then, is read every hour, once more shortly after midnight on that day, and then this one opens by itself. Tell the person to stop the old one the evening before'
  );
const toStart = (opens: z.infer<typeof Opens>, unread = false): Start =>
  opens === "now" ? { when: "now", unread } : opens === "later" ? { when: "later" } : { when: "on", day: opens };

const ASKED: Readonly<Record<Ask["ask"], string>> = {
  columns: "Which column holds the start of a booking could not be told. Look at headings and pass columns.",
  length: "The table says when bookings start and not how long they are. Ask the person and pass length_minutes, or pass columns if a column says it.",
  day_first: "The dates can be read two ways. Ask the person and pass day_first.",
  zone: "The calendar names no time zone. Ask the person and pass timezone.",
};

const describeSummary = (s: Summary) => ({
  name: s.name,
  timezone: s.zone,
  weekly_hours: fromWeek(s.week),
  weekly_hours_from: s.hours === "you" ? "you" : s.hours === "bookings" ? "guessed from the bookings, so ask the person whether they are right" : "too few bookings to guess from: these are only a default, so ask the person",
  slot_minutes: s.slotMinutes,
  capacity: s.capacity,
  most_at_once: s.most,
  split_by: s.by ?? "none",
  as: s.as,
  calendars_or_tables: s.parts.slice(0, 50).map((p) => ({ name: p.name, bookings: p.bookings })),
  can_split_by: s.ways.map((w) => ({ split_by: w.by, gives: w.parts })),
  bookings: s.bookings,
  first: s.first,
  last: s.last,
  repeating_until: s.until,
  whole_days: { count: s.wholeDays, close_the_calendar: s.wholeDaysClose },
  not_confirmed: s.unconfirmed,
  without_a_room: s.withoutPart,
  sold_twice: { count: s.doubled.length, times: s.doubled.slice(0, SHOWN).map((d) => ({ when: d.when, in: d.part })) },
  left_out: { cancelled: s.leftOut.cancelled, marked_free: s.leftOut.free, without_length: s.leftOut.noLength },
  could_not_be_read: s.unreadable.length,
  ...(s.table && { headings: s.table.headings, columns: s.table.columns }),
});

export function registerImportTools(server: McpServer, imports: ImportService, caller: MeetingsCaller, bookingBase: string | null): void {
  const describeImport = (i: ImportView) => ({
    import_id: i.id,
    name: i.name,
    calendars: i.calendars.map((c) => ({ calendar_id: c.id, name: c.name, booking_link: bookingBase ? `${bookingBase}/b/${c.id}` : null })),
    tables: i.tables,
    open: i.state.is === "open",
    opens_on: i.state.is === "waiting" ? i.state.until : null,
    reads_again_from: i.readsFrom,
    last_read: new Date(i.lastRead.at).toISOString(),
    last_read_problem: i.lastRead.problem,
  });

  server.registerTool(
    "import_calendar",
    {
      title: "Bring over an old calendar",
      description:
        "Use this to bring somebody's calendar over from Google Calendar, Outlook, Apple Calendar or a booking system, with the bookings already in it, so that nothing already sold can be sold again. Pass link (a public or secret iCal address, https or webcal) or text (what is in an exported .ics or .csv file). Without create, nothing is made: you get what was understood, with the opening hours, rooms and length of a booking it guessed. Show the person, correct what is wrong with the other arguments, then call again with the same source, create true and opens. For a newer export of a calendar brought over before, pass its import_id: without create you get what would change, with create it is changed, and nothing is ever there twice. Names of the people who booked are copied for the owner's eyes and are not in the answer.",
      inputSchema: {
        link: z.string().max(2_000).optional().describe("In Google Calendar: Settings, the calendar, “Secret address in iCal format”. In Outlook: Settings, Shared calendars, Publish, the ICS link"),
        text: z.string().max(MAX_TEXT).optional().describe("The whole content of an .ics or .csv file"),
        create: z.boolean().default(false),
        opens: Opens.optional(),
        import_id: z.string().max(64).optional().describe("For a newer export; list_imports shows them"),
        missing: z.enum(["remove", "keep"]).default("keep").describe("With import_id: what happens to bookings the newer export no longer has. remove when it is a full export, keep when it covers only a part"),
        name: z.string().max(60).optional(),
        timezone: z.string().max(64).optional().describe("Place-based, e.g. Europe/Berlin; only when the calendar doesn't name the right one"),
        weekly_hours: WeeklyHours.optional(),
        slot_minutes: z.number().int().optional().describe(`Length of one new booking: ${ALLOWED_SLOT_MINUTES.join(", ")} minutes`),
        capacity: z.number().int().optional().describe(`How many bookings fit at the same time in each, 1 to ${MAX_CAPACITY}`),
        split_by: z.enum([...LABEL_KINDS, "none"]).optional().describe("What tells rooms, courts or people apart, so that each is booked by itself; can_split_by in the answer lists what this source offers"),
        as: z.enum(["calendars", "tables"]).optional().describe("Several rooms as calendars of their own, or as tables on the plan of one calendar"),
        whole_days: z.enum(["close", "leave out"]).optional().describe("Whether entries over whole days, such as holidays, close the calendar. Defaults to close"),
        columns: z.partialRecord(z.enum(CSV_FIELDS), z.string().max(200)).optional().describe("For a table: which heading holds what, only when the guess in the answer is wrong. Replaces the whole guess"),
        day_first: z.boolean().optional().describe("For a table: whether 03/04 is 3 April"),
        length_minutes: z.number().int().min(5).max(1_440).optional().describe("For a table without ends"),
      },
    },
    async (a) => {
      if ((a.link === undefined) === (a.text === undefined)) return refused("Pass either link or text.");
      const source: Source = a.link !== undefined ? { kind: "link", url: a.link } : { kind: "file", bytes: new TextEncoder().encode(a.text) };

      if (a.import_id !== undefined) {
        const changed = await imports.refresh(caller.principalId, a.import_id, { source, gone: a.missing, apply: a.create });
        if (!changed.ok) return refused(changed.error);
        const d = changed.value;
        return ok({
          changed: a.create,
          added: d.add,
          removed: d.remove,
          unchanged: d.unchanged,
          no_longer_in_the_export: d.missing,
          sold_here_and_there: d.clashes.slice(0, SHOWN).map((c) => c.when),
          rooms_without_a_calendar_here: d.newParts.slice(0, 50),
          could_not_be_read: d.unreadable.length,
        });
      }

      const choices: Choices = {
        name: a.name,
        zone: a.timezone,
        week: a.weekly_hours && toWeek(a.weekly_hours),
        slotMinutes: a.slot_minutes,
        capacity: a.capacity,
        splitBy: a.split_by === "none" ? null : a.split_by,
        as: a.as,
        wholeDays: a.whole_days,
        csv: { columns: a.columns, dayFirst: a.day_first, lengthMinutes: a.length_minutes },
      };
      if (!a.create) {
        const seen = await imports.preview(caller.principalId, { source, choices, browserZone: null });
        if (!seen.ok) return refused(seen.error);
        if (seen.value.state === "ready") return ok({ created: false, understood: describeSummary(seen.value.summary) });
        return ok({
          created: false,
          questions: seen.value.asks.map((q) => ({ ...q, what_to_do: ASKED[q.ask] })),
          ...(seen.value.table && { headings: seen.value.table.headings, columns: seen.value.table.columns }),
        });
      }
      if (a.opens === undefined) return refused("Ask the person when this calendar takes over from the old one, and pass opens.");
      const made = await imports.create(caller.principalId, { source, choices, browserZone: null, start: toStart(a.opens) });
      return made.ok ? ok({ created: true, import: describeImport(made.value.import), understood: describeSummary(made.value.summary) }) : refused(made.error);
    }
  );

  server.registerTool(
    "list_imports",
    {
      title: "Calendars brought over",
      description: "Use this to see the calendars brought over with import_calendar: whether each is open or still waits for its day, when its old calendar was last read, and what went wrong if it could not be.",
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {},
    },
    async () => ok({ imports: imports.list(caller.principalId).map(describeImport) })
  );

  server.registerTool(
    "open_import",
    {
      title: "Open a calendar brought over",
      description: "Use this when the old calendar has stopped taking bookings, or to move the day it stops. With opens now, a link is read one last time, then people can book here and the link is forgotten. If that reading fails the calendar stays closed and you are told why.",
      inputSchema: {
        import_id: z.string().max(64),
        opens: Opens,
        without_reading: z.boolean().default(false).describe("Open even if the old calendar cannot be read any more. Bookings made there since the last reading are then missing here, so ask the person first"),
      },
    },
    async ({ import_id, opens, without_reading }) => {
      const set = await imports.setStart(caller.principalId, import_id, toStart(opens, without_reading));
      return set.ok ? ok(describeImport(set.value)) : refused(set.error);
    }
  );

  server.registerTool(
    "undo_import",
    {
      title: "Take back an import",
      description: "Use this when a calendar was brought over wrongly and is not open yet: its calendars go, with the bookings copied into them. The old calendar is not touched. One that people can already book on is deleted with delete_calendar instead.",
      annotations: { destructiveHint: true },
      inputSchema: { import_id: z.string().max(64) },
    },
    async ({ import_id }) => {
      const undone = await imports.undo(caller.principalId, import_id);
      return undone.ok ? ok({ undone: true }) : refused(undone.error);
    }
  );
}
