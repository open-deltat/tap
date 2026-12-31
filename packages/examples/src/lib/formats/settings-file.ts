import { z } from "zod";
import type { Outcome } from "../bookable-service";
import { Answer, MAX_LONG_ANSWER, MAX_QUESTIONS, MAX_QUESTION_LENGTH } from "../booking-questions";
import { BookingRules } from "../booking-rules";
import { FloorPlanInputSchema, MAX_FLOOR_ITEMS, MAX_ITEM_NAME_LENGTH } from "../floor-plan";
import { formatMoney } from "../money";
import { Listed, MAX_LISTED, MAX_LISTED_NAME_LENGTH } from "../people-list";

// The file in an export that says everything about its calendars, so that nothing has to be guessed when
// they are brought into another account or onto another server. The export (lib/export) writes it and the
// import (lib/import) reads it, both by the one schema below.
//
// Whoever imports it may have been given it by a stranger. So it can claim nothing about owners, and
// what it says about a calendar goes through the same checks as what an owner types.

export const SETTINGS_FILE = "settings-for-deltat.json";
const FORMAT = "deltat-calendars";
/**
 * Goes up with every change to the schema, also when something is only added: an older site would otherwise lose it without a word.
 * 1: until there were lists of people or rooms. Still read.
 */
const VERSION = 2;

const Moment = z.iso.datetime();
const Money = z.strictObject({ cents: z.number().int().min(0), currency: z.string().max(3) });
/** Long enough for whatever an old calendar had in a title. */
const Words = z.string().max(20_000);
/** Of a table or seat on a plan, or of a person or room on a list. */
const TableName = z.string().min(1).max(Math.max(MAX_ITEM_NAME_LENGTH, MAX_LISTED_NAME_LENGTH));
const Hours = z.array(z.strictObject({ start: z.string().max(5), end: z.string().max(5) })).max(50);
const FEW = 1_000;

/** Without ids: a plan that is brought over gets tables of its own. Told apart by name, as on every plan. */
const Plan = FloorPlanInputSchema.omit({ revision: true }).extend({
  items: z.array(FloorPlanInputSchema.shape.items.element.omit({ id: true })).min(1).max(MAX_FLOOR_ITEMS),
});

const OwnBooking = z.strictObject({
  /** The same in every export, so that a newer one finds it again. */
  id: z.string().min(1).max(100),
  start: Moment,
  end: Moment,
  /** On a plan, everything that was booked in one go. */
  tables: z.array(TableName).min(1).max(MAX_FLOOR_ITEMS).optional(),
  /** Null where nobody knows. */
  name: Words.nullable(),
  email: Words.nullable(),
  note: Words.nullable(),
  /** To the owner's questions, each as it was asked then. */
  answers: z.array(z.strictObject({ question: Answer.shape.question.max(MAX_QUESTION_LENGTH), answer: Answer.shape.answer.max(MAX_LONG_ANSWER) })).min(1).max(MAX_QUESTIONS).optional(),
  /** By card. The money and its refund stay where it was paid. */
  paid: Money.optional(),
  /** Closes the days, however many fit at the same time. */
  wholeDay: z.literal(true).optional(),
  /** Where several fit and it takes more than one. */
  places: z.number().int().min(2).max(FEW).optional(),
});
export type OwnBooking = Readonly<z.output<typeof OwnBooking>>;

const OwnCalendar = z.strictObject({
  id: z.string().min(1).max(100),
  name: z.string().max(200),
  timezone: z.string().max(64),
  /** Opening hours by weekday, 0 = Sunday. */
  week: z.partialRecord(z.enum(["0", "1", "2", "3", "4", "5", "6"]), Hours),
  slotMinutes: z.number().int(),
  /** How many bookings fit at the same time. */
  capacity: z.number().int(),
  /** Kept free after each booking. */
  bufferMinutes: z.number().int(),
  takesMeetingRequests: z.union([z.boolean(), z.literal("when_soon")]),
  rules: BookingRules,
  requireLoginToBook: z.boolean(),
  price: Money.nullable(),
  display: z.string().max(100),
  /** How search finds it, or null. */
  listing: z.strictObject({ kind: z.string().max(100), place: z.string().max(500), lat: z.number(), lon: z.number(), website: z.string().max(500).optional() }).nullable(),
  plan: Plan.nullable(),
  /** A list of people or rooms instead of a plan, each with its own hours where it has some. */
  people: z.array(Listed).min(1).max(MAX_LISTED).nullable().default(null),
  /** Closed for once, all of it or one table. */
  closed: z.array(z.strictObject({ start: Moment, end: Moment, table: TableName.optional() })).max(100_000),
  bookings: z.array(OwnBooking),
});
export type OwnCalendar = Readonly<z.output<typeof OwnCalendar>>;

/** What people pick from on it, on its plan or its list. */
export const partsOf = ({ plan, people }: Pick<OwnCalendar, "plan" | "people">): readonly { readonly name: string }[] => plan?.items ?? people ?? [];

const Head = z.object({ format: z.literal(FORMAT), version: z.number() });
/** The bookings are looked at one by one afterwards, because there can be a great many. */
const File = z.strictObject({
  format: z.literal(FORMAT),
  version: z.number().int().min(1).max(VERSION),
  exportedAt: Moment,
  calendars: z.array(OwnCalendar.extend({ bookings: z.array(z.unknown()) })).max(FEW),
});

export interface OwnCalendars {
  readonly exportedAt: number;
  readonly calendars: readonly OwnCalendar[];
}

export const settingsFile = ({ exportedAt, calendars }: OwnCalendars): string =>
  JSON.stringify({ format: FORMAT, version: VERSION, exportedAt: new Date(exportedAt).toISOString(), calendars: [...calendars] } satisfies z.input<typeof File>);

const NEWER = "This export comes from a newer version of Δt than this site runs. Bring this site up to date first, then try again.";
const BROKEN = "The settings in this export are damaged or were changed by hand, so nothing was read. Export your calendars again.";
const broken = (issue: z.core.$ZodIssue | undefined, within: readonly PropertyKey[] = []): { ok: false; error: string } => {
  const where = [...within, ...(issue?.path ?? [])].map(String).join(", ");
  return { ok: false, error: where === "" ? BROKEN : `${BROKEN} (${where.slice(0, 200)})` };
};

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Whether a text is meant to be such a file, whatever else is wrong with it. */
export const isSettingsFile = (text: string): boolean => text.trimStart().startsWith("{") && text.slice(0, 1_000).includes(`"${FORMAT}"`);

/** `turn` is awaited between bookings, for a file with very many. */
export async function readSettings(text: string, turn: () => Promise<void>): Promise<Outcome<OwnCalendars>> {
  const said = parsed(text);
  const head = Head.safeParse(said);
  if (!head.success) return broken(undefined);
  if (head.data.version > VERSION) return { ok: false, error: NEWER };
  const file = File.safeParse(said);
  if (!file.success) return broken(file.error.issues[0]);
  const calendars: OwnCalendar[] = [];
  for (const [i, calendar] of file.data.calendars.entries()) {
    const bookings: OwnBooking[] = [];
    for (const [n, booking] of calendar.bookings.entries()) {
      await turn();
      const read = OwnBooking.safeParse(booking);
      if (!read.success) return broken(read.error.issues[0], ["calendars", i, "bookings", n]);
      bookings.push(read.data);
    }
    calendars.push({ ...calendar, bookings });
  }
  return { ok: true, value: { exportedAt: Date.parse(file.data.exportedAt), calendars } };
}

/** What an owner sees beside a booking's time and name. Whoever cancels it has to know that the money is elsewhere. */
export const noteOf = ({ note, paid }: Pick<OwnBooking, "note" | "paid">): string | null =>
  [paid && `paid by card: ${formatMoney(paid.cents, paid.currency, "en")}`, note].filter((part) => typeof part === "string").join(", ") || null;

/** What a calendar or a table is called where each needs a name of its own. */
export const placeName = (calendar: Pick<OwnCalendar, "name">, table: string | null): string => (table === null ? calendar.name : `${calendar.name}, ${table}`);
