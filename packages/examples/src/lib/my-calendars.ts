import type { DeltaT } from "@open-deltat/client";
import { normalizeBookableName, resourceIdsOf, type BookableRecord, type BookableRegistry, type NotOpenYet } from "./public-bookables";
import type { WeekHours } from "../examples/builder/schedule";
import { ALLOWED_SLOT_MINUTES, isKnownTimeZone, type Outcome } from "./bookable-service";
import { checkOwnWeeks, checkWeek } from "./check-week";
import {
  checkPrice,
  cancelOwnedBooking,
  createOwnedCalendar,
  deleteOwnedCalendar,
  renameOwnedCalendar,
  saveAvailability,
  setOwnedBookingRules,
  setOwnedCalendarListing,
  setOwnedCalendarShape,
} from "./owned-calendar-service";
import { DEFAULT_RULES, changeRules, whyNobodyCanBook, type BookingMode, type BookingRules } from "./booking-rules";
import { closeForOnce, closedTimes, openAgain, type ClosedTime, type CloseInput } from "./closed-times";
import { changePeople, readPlaceDay, setFloorPlan } from "./place-service";
import type { PlaceTime } from "./place-times";
import type { FloorPlan } from "./floor-plan";
import { openWeek, weeksTogether } from "./own-hours";
import { changeList, isList, type ListChange, type NextListed, type Plan } from "./people-list";
import { DEFAULT_DISPLAY, checkDisplay, type Display } from "./calendar-displays";
import type { BookingDetailsStore } from "./booking-details";
import type { Cancelling } from "./cancelling";
import type { StillTaken } from "./import/still-taken";
import { keepAddress, type GuestMail, type GuestNotes } from "./guest-mail";
import type { Listing, ListingInput } from "./listings";
import type { MeetingService } from "./meeting-request-service";
import type { RequestContact } from "./meeting-requests";
import { listOwnerBookings, type OwnerBookingsQuery } from "./owner-bookings";
import type { Purchases } from "./purchase-service";
import { LIMITS } from "./site-limits";

// The signed-in caller's own calendars: list, create, update and delete them. Calendars are created
// only here, for the hosted MCP, for the form on /new and for bringing an old one over (lib/import),
// so all have one set of checks and limits, and every write goes through the same owned-calendar path
// the dashboard edits with.
//
// Capacity and turnover are read back from the kernel, which is the only place they are kept.

export const MAX_CALENDARS_PER_OWNER = LIMITS.calendarsPerOwner;
export const MAX_CAPACITY = 500;
export const MAX_BUFFER_MINUTES = 240;
export const CAPACITY_RULE = `For places at the same time, write a whole number from 1 to ${MAX_CAPACITY}.`;
export const BUFFER_RULE = `For the break after each booking, write whole minutes from 0 to ${MAX_BUFFER_MINUTES}.`;
export const DEFAULT_SLOT_MINUTES = 30;

const NINE_TO_FIVE = [{ start: "09:00", end: "17:00" }];
/** Monday to Friday, 09:00 to 17:00, in the calendar's own zone. */
export const DEFAULT_WEEK: WeekHours = { 1: NINE_TO_FIVE, 2: NINE_TO_FIVE, 3: NINE_TO_FIVE, 4: NINE_TO_FIVE, 5: NINE_TO_FIVE };

/** The one answer for a calendar that is not the caller's, whether it exists or not. */
export const NOT_YOURS = "You do not own this calendar.";
const READ_FAILED = "That calendar could not be read just now. Try again.";
const PLACE_BASED_ZONE = "Use a place-based zone such as Europe/Berlin.";

/** IANA's place-based areas. Legacy names (CET, EST, US/Eastern, Etc/GMT+1) are refused: their rules are not a place's. */
export const ZONE_AREAS = ["Africa", "America", "Antarctica", "Arctic", "Asia", "Atlantic", "Australia", "Europe", "Indian", "Pacific"] as const;

export interface MyCalendarsDeps {
  dt: DeltaT;
  registry: BookableRegistry;
  /** Absolute origin for booking links, e.g. https://delt.at; null leaves links out. */
  bookingBase: string | null;
  /** Revokes the live booking passes on a calendar being deleted (booking-pass-service revokeAllOn). */
  revokePasses: (owner: string, calendarId: string) => Promise<Outcome<number>>;
  payments: Pick<Purchases, "refundCalendar" | "refundBooking" | "paidFor">;
  meetings: Pick<MeetingService, "bookingCancelled" | "forgetCalendar">;
  cancelling: Pick<Cancelling, "cancel">;
  stillTaken: Pick<StillTaken, "after">;
  details: BookingDetailsStore;
  mail: GuestNotes & Pick<GuestMail, "signedIn">;
  /** Left out: everybody signed in may. Somebody's own site lets only its owners (accounts-live.ts). */
  mayCreate?: (principalId: string) => boolean;
  now?: () => number;
}

/** The booking mode as assistants have always read and set it, with the third one beside yes and no. */
export type TakesRequests = boolean | "when_soon";
export const takesRequestsIn = (mode: BookingMode): TakesRequests => (mode === "soon" ? "when_soon" : mode === "request");
const modeFor = (takes: TakesRequests): BookingMode => (takes === "when_soon" ? "soon" : takes ? "request" : "instant");

export interface MyCalendar {
  readonly id: string;
  readonly name: string;
  readonly timezone: string;
  /** Opening hours per weekday (0 = Sunday), as last set. */
  readonly week: WeekHours;
  readonly slotMinutes: number;
  readonly takesMeetingRequests: TakesRequests;
  readonly rules: BookingRules;
  /** Why nobody can book under these rules any more, or null. Dates run out by themselves. */
  readonly nobodyCanBook: string | null;
  /** How many bookings may overlap: 1 for a person or a room, 12 for a class of twelve. */
  readonly capacity: number;
  /** Turnover kept free after each booking. */
  readonly bufferMinutes: number;
  /** For one booking, or null where it is free. A table or seat on the plan can have its own. */
  readonly price: { readonly cents: number; readonly currency: string } | null;
  /** How its public booking page looks, unless it has a plan. */
  readonly display: Display;
  /** The tables, seats, people or rooms to pick from; null where the calendar itself is booked. */
  readonly floor: Plan | null;
  /** What and where search shows it as; null while it is not in search. */
  readonly listing: Listing | null;
  /** The public page where people book (or ask for) a time. */
  readonly bookingLink: string | null;
  /** Why nobody can book on it yet, or null. */
  readonly notOpenYet: NotOpenYet | null;
  /** Part of the made-up business its owner looks around in. */
  readonly example: boolean;
  readonly createdAt: number;
}

export interface CreateCalendarInput {
  name: string;
  timezone: string;
  slotMinutes?: number;
  week?: WeekHours;
  takesMeetingRequests?: TakesRequests;
  /** A BookingRulesInput (booking-rules.ts), checked like everything from outside. */
  rules?: unknown;
  capacity?: number;
  bufferMinutes?: number;
  /** null is free of charge. */
  price?: PriceInput | null;
  /** A view from calendar-displays.ts; checked, since it arrives from outside. */
  display?: string;
  /** A FloorPlanInput (floor-plan.ts), checked like everything from outside. */
  floor?: unknown;
  /** People or rooms to pick from instead of a plan, each with hours of its own or the calendar's (people-list.ts). */
  people?: ListChange["add"];
  /** Only from lib/import: made, but closed to everybody until openOwnedCalendar. */
  notOpenYet?: NotOpenYet;
  /** Only from example-service.ts, which has its own limits. */
  example?: boolean;
}

/** How many more calendars this account can make. An example takes no place. */
export const calendarsLeft = (registry: Pick<BookableRegistry, "listOwned">, owner: string): number =>
  MAX_CALENDARS_PER_OWNER - registry.listOwned(owner).filter((r) => !r.example).length;

/** A refusal that is about one field of what was sent says which, so a form can show it there. */
type Checked<T> = { ok: true; value: T } | { ok: false; error: string; field?: keyof CreateCalendarInput };

export interface PriceInput {
  cents: number;
  /** Left out: the calendar's own, EUR to begin with. */
  currency?: string;
}

export interface ClosedView {
  id: string;
  start: number;
  end: number;
  timezone: string;
  /** The table or seat, or null when all of the calendar is closed. */
  table: string | null;
}

/** What update can change; anything left out stays as it is. */
export interface UpdateCalendarInput {
  name?: string;
  week?: WeekHours;
  slotMinutes?: number;
  capacity?: number;
  bufferMinutes?: number;
  takesMeetingRequests?: TakesRequests;
  /** As on create. The rules left out stay. */
  rules?: unknown;
  price?: PriceInput | null;
}

const ONLY_OWNERS = "Only the owners of this site set up calendars here. Booking works with any account.";

export interface MyCalendarsService {
  /** Why this account cannot have one more calendar, or null. Those it is creating right now count. */
  noRoomFor(owner: string): string | null;
  /** The caller's calendars, newest first; nobody else's, ever. */
  list(owner: string): Promise<Outcome<MyCalendar[]>>;
  /** `contact` is what the identity provider says about the owner: where they hear about bookings. */
  create(owner: string, input: CreateCalendarInput, contact?: () => Promise<RequestContact | null>): Promise<Checked<MyCalendar>>;
  /** What create would say to this without writing anything, for somebody who still has to sign in. */
  check(input: CreateCalendarInput): Checked<unknown>;
  /** Change a calendar the caller owns; existing bookings stay. */
  update(owner: string, calendarId: string, input: UpdateCalendarInput): Promise<Outcome<MyCalendar>>;
  /** Delete a calendar the caller owns; refused while it has future bookings or somebody is booking a time on it. */
  delete(owner: string, calendarId: string): Promise<Outcome<{ id: string; revokedPasses: number }>>;
  /** Change how a calendar the caller owns shows publicly; refused when the view does not fit it. */
  setDisplay(owner: string, calendarId: string, display: string): Promise<Outcome<MyCalendar>>;
  /** Draw the tables or seats of a calendar the caller owns, change the drawing, or drop it with null and the `revision` it has. */
  setFloor(owner: string, calendarId: string, plan: unknown, revision?: number): Promise<Outcome<MyCalendar>>;
  /** Add people or rooms to a calendar the caller owns, change some, or take some off it. */
  changePeople(owner: string, calendarId: string, change: ListChange): Promise<Outcome<MyCalendar>>;
  /** The plan of a calendar the caller owns, and with a day (YYYY-MM-DD) what is free at each time on it. */
  readFloor(owner: string, calendarId: string, day: string | null): Promise<Outcome<{ calendar: MyCalendar; floor: FloorPlan; times: PlaceTime[] }>>;
  /** Close a calendar the caller owns for once, or only `tables` of its plan, given by name. */
  close(owner: string, calendarId: string, input: Omit<CloseInput, "items"> & { tables: string[] | null }): Promise<Outcome<{ closed: ClosedView[]; stillBooked: number }>>;
  /** What is closed for once on a calendar the caller owns and not over. */
  closedTimes(owner: string, calendarId: string): Promise<Outcome<ClosedView[]>>;
  openAgain(owner: string, calendarId: string, closedId: string): Promise<Outcome<null>>;
  /** Who booked on the calendars the caller owns, a page at a time. */
  bookings(owner: string, query: OwnerBookingsQuery): ReturnType<typeof listOwnerBookings>;
  /** Cancel a booking on a calendar the caller owns, with all that was booked in one go. */
  cancelBooking(owner: string, calendarId: string, bookingId: string): ReturnType<typeof cancelOwnedBooking>;
  /** Let search find a calendar the caller owns, or take it out again with null. */
  setListing(owner: string, calendarId: string, listing: ListingInput | null): Promise<Outcome<MyCalendar>>;
}

const fail = <T>(error: string): Outcome<T> => ({ ok: false, error });
const ok = <T>(value: T): Outcome<T> => ({ ok: true, value });
const about = <T>(field: keyof CreateCalendarInput, checked: Outcome<T>): Checked<T> => (checked.ok ? checked : { ...checked, field });

const isWhole = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;
const bufferMinutesOf = (bufferAfter: number | null) => (bufferAfter ? Math.round(bufferAfter / 60_000) : 0);
const futureBookingsLabel = (n: number) => `${n} future booking${n === 1 ? "" : "s"}`;

const closedView =
  (record: BookableRecord) =>
  ({ id, resourceId, start, end }: ClosedTime): ClosedView => ({
    id,
    start,
    end,
    timezone: record.timezone,
    table: record.floor?.items.find((i) => i.id === resourceId)?.name ?? null,
  });

/** UTC, or a known Area/Location name. */
function checkZone(zone: string): Outcome<string> {
  const [area] = zone.split("/");
  const placeBased = zone === "UTC" || (zone.includes("/") && ZONE_AREAS.some((a) => a === area));
  return placeBased && isKnownTimeZone(zone) ? ok(zone) : fail(PLACE_BASED_ZONE);
}

/** The zones a calendar can be in, for somebody to pick from. */
export const calendarZones = (): string[] => ["UTC", ...Intl.supportedValuesOf("timeZone").filter((zone) => zone !== "UTC" && checkZone(zone).ok)];

function checkName(raw: string): Outcome<string> {
  if (raw.trim() === "") return fail("Give it a name, for example Consultations.");
  try {
    return ok(normalizeBookableName(raw));
  } catch (err) {
    return fail(err instanceof Error ? err.message : "That name will not work.");
  }
}

/** The people or rooms a new calendar starts with, none where nobody asked for any. */
function checkPeople({ people, floor }: CreateCalendarInput, slotMinutes: number, capacity: number, mode: BookingMode): Outcome<readonly NextListed[]> {
  if (people === undefined) return ok([]);
  if (floor != null) return fail("A calendar has a floor plan or a list of people or rooms, not both.");
  if (capacity !== 1) return fail("Each person or room is booked by itself, so leave the capacity at 1.");
  if (mode !== "instant") return fail("People or rooms on one calendar are booked directly. Turn meeting requests off.");
  const list = changeList([], { add: people });
  if (!list.ok) return list;
  const hours = checkOwnWeeks(list.value, slotMinutes);
  return hours.ok ? list : hours;
}

export function createMyCalendars(deps: MyCalendarsDeps): MyCalendarsService {
  const now = () => deps.now?.() ?? Date.now();
  // Creates in flight per owner, counted with the calendars they already own, so a burst of calls
  // cannot all pass the cap before the first one is registered. One process, as the registry is.
  const creating = new Map<string, number>();
  const adjustCreating = (owner: string, by: number) => {
    const next = (creating.get(owner) ?? 0) + by;
    if (next > 0) creating.set(owner, next);
    else creating.delete(owner);
  };

  const noRoomFor = (owner: string): string | null => {
    if (deps.mayCreate?.(owner) === false) return ONLY_OWNERS;
    return calendarsLeft(deps.registry, owner) - (creating.get(owner) ?? 0) < 1
      ? `You already have ${MAX_CALENDARS_PER_OWNER} calendars, the most one account can have. Delete one first.`
      : null;
  };

  const view = (record: BookableRecord, kernel: { capacity: number; bufferAfter: number | null }): MyCalendar => ({
    id: record.id,
    name: record.name,
    timezone: record.timezone,
    week: record.week,
    slotMinutes: record.slotMinutes,
    takesMeetingRequests: takesRequestsIn(record.bookingMode),
    rules: record.rules,
    nobodyCanBook: isKnownTimeZone(record.timezone)
      ? whyNobodyCanBook({ ...record, week: openWeek(record), turnoverMinutes: bufferMinutesOf(kernel.bufferAfter) }, now())
      : "Nobody can book: this calendar's time zone could not be read. Whoever runs this site has to correct it.",
    capacity: kernel.capacity,
    bufferMinutes: bufferMinutesOf(kernel.bufferAfter),
    price: record.priceCents === null ? null : { cents: record.priceCents, currency: record.currency },
    display: record.display,
    floor: record.floor,
    listing: record.listing,
    bookingLink: deps.bookingBase ? `${deps.bookingBase}/b/${record.id}` : null,
    notOpenYet: record.notOpenYet,
    example: record.example,
    createdAt: record.createdAt,
  });

  /** Bookings on the calendar or its tables that have not ended yet; null when they could not be read. */
  const futureBookings = (record: BookableRecord): Promise<number | null> =>
    deps.dt.bookings
      .getMany(resourceIdsOf(record))
      .then((bookings) => Object.values(bookings).flat().filter((b) => b.end > now()).length)
      .catch(() => null);

  /**
   * Take back a calendar whose create failed after it was registered, so that "nothing was created"
   * stays true. The registry entry goes whatever happens: that is what lists the calendar, counts it
   * against the cap and serves its page. If deltat cannot delete the resource, the leftover is
   * invisible without its entry and harmless, and its id is logged so an operator can remove it.
   * (Deleting an existing calendar is the opposite case, and keeps its entry when deltat fails, so
   * the owner can retry: see deleteOwnedCalendar.)
   */
  const discardHalfMade = async (id: string, owner: string) => {
    await deps.dt.resources.delete(id).catch((err: unknown) => {
      console.error(`Calendar create rolled back, but deltat resource ${id} could not be deleted and is left orphaned:`, err);
    });
    deps.registry.unregisterOwned(id, owner);
  };

  /** Everything checkable before a resource exists, so a refusal writes nothing. */
  const check = (
    input: CreateCalendarInput
  ): Checked<{ timezone: string; slotMinutes: number; week: WeekHours; capacity: number; bufferMinutes: number; display: Display; bookingMode: BookingMode; rules: BookingRules; people: readonly NextListed[] }> => {
    const name = about("name", checkName(input.name));
    if (!name.ok) return name;
    const timezone = about("timezone", checkZone(input.timezone));
    if (!timezone.ok) return timezone;
    const slotMinutes = input.slotMinutes ?? DEFAULT_SLOT_MINUTES;
    if (!ALLOWED_SLOT_MINUTES.includes(slotMinutes)) return about("slotMinutes", fail(`Pick a slot length of ${ALLOWED_SLOT_MINUTES.join(", ")} minutes.`));
    const capacity = input.capacity ?? 1;
    if (!isWhole(capacity, 1, MAX_CAPACITY)) return about("capacity", fail(CAPACITY_RULE));
    const bufferMinutes = input.bufferMinutes ?? 0;
    if (!isWhole(bufferMinutes, 0, MAX_BUFFER_MINUTES)) return about("bufferMinutes", fail(BUFFER_RULE));
    const price = about("price", checkPrice(input.price?.cents ?? null, input.price?.currency));
    if (!price.ok) return price;
    const week = input.week ?? DEFAULT_WEEK;
    const hours = about("week", checkWeek(week, slotMinutes));
    if (!hours.ok) return hours;
    const bookingMode = modeFor(input.takesMeetingRequests ?? false);
    const people = about("people", checkPeople(input, slotMinutes, capacity, bookingMode));
    if (!people.ok) return people;
    const display = checkDisplay(input.display ?? DEFAULT_DISPLAY, { capacity, bufferMinutes, takesMeetingRequests: bookingMode !== "instant" });
    if (!display.ok) return display;
    const rules = about("rules", changeRules({ rules: DEFAULT_RULES, timezone: timezone.value, week: weeksTogether([week, ...people.value.flatMap((p) => (p.week ? [p.week] : []))]), slotMinutes, turnoverMinutes: bufferMinutes }, input.rules ?? {}, now()));
    if (!rules.ok) return rules;
    return ok({ timezone: timezone.value, slotMinutes, week, capacity, bufferMinutes, display: display.value, bookingMode, rules: rules.value, people: people.value });
  };

  return {
    check,

    async list(owner) {
      const records = deps.registry.listOwned(owner);
      const kernel = await Promise.all(records.map((r) => deps.dt.resources.find(r.id))).catch(() => null);
      if (!kernel) return fail("Your calendars could not be read just now. Try again.");
      // A registry entry whose resource is gone cannot be booked, so it is not offered as a calendar.
      return ok(
        records.flatMap((record, i) => {
          const resource = kernel[i];
          return resource ? [view(record, resource)] : [];
        })
      );
    },

    noRoomFor,

    async create(owner, input, contact) {
      if (deps.mayCreate?.(owner) === false) return fail(ONLY_OWNERS);
      const checked = check(input);
      if (!checked.ok) return checked;
      const { timezone, slotMinutes, week, capacity, bufferMinutes, display, bookingMode, rules, people } = checked.value;
      const counts = input.example ? 0 : 1;
      const noRoom = input.example ? null : noRoomFor(owner);
      if (noRoom !== null) return fail(noRoom);

      adjustCreating(owner, counts);
      try {
        const made = await createOwnedCalendar(deps, {
          name: input.name,
          timezone,
          owner,
          capacity,
          bufferMinutes,
          bookingMode,
          rules,
          display,
          notOpenYet: input.notOpenYet,
          example: input.example,
        });
        if (!made.ok) return made;
        const { id } = made.value;
        const open = await saveAvailability(deps, {
          id,
          owner,
          week,
          slotMinutes,
          priceCents: input.price?.cents ?? null,
          currency: input.price?.currency,
        }).catch((): Outcome<BookableRecord> => ({ ok: false, error: "The opening hours could not be written, so nothing was created." }));
        const withPlan = () => {
          if (input.floor != null) return setFloorPlan(deps, { id, owner, plan: input.floor });
          return people.length > 0 ? changePeople(deps, { id, owner, change: { add: people } }) : open;
        };
        const saved = open.ok ? await withPlan() : open;
        if (!saved.ok) {
          await discardHalfMade(id, owner);
          return saved;
        }
        if (deps.mail.on && contact) keepAddress(deps.mail, owner, await contact().catch(() => null));
        return ok(view(saved.value, { capacity, bufferAfter: bufferMinutes ? bufferMinutes * 60_000 : null }));
      } finally {
        adjustCreating(owner, -counts);
      }
    },

    async update(owner, calendarId, input) {
      const record = deps.registry.authorizeOwner(calendarId, owner);
      if (!record) return fail(NOT_YOURS);
      const resource = await deps.dt.resources.find(calendarId).catch(() => null);
      if (!resource) return fail(READ_FAILED);

      // Every check before any write, so a refusal changes nothing.
      const currentBuffer = bufferMinutesOf(resource.bufferAfter);
      const slotMinutes = input.slotMinutes ?? record.slotMinutes;
      if (!ALLOWED_SLOT_MINUTES.includes(slotMinutes)) return fail(`Pick a slot length of ${ALLOWED_SLOT_MINUTES.join(", ")} minutes.`);
      const capacity = input.capacity ?? resource.capacity;
      if (!isWhole(capacity, 1, MAX_CAPACITY)) return fail(CAPACITY_RULE);
      const bufferMinutes = input.bufferMinutes ?? currentBuffer;
      if (!isWhole(bufferMinutes, 0, MAX_BUFFER_MINUTES)) return fail(BUFFER_RULE);
      const week = input.week ?? record.week;
      const hoursChange = input.week !== undefined || input.slotMinutes !== undefined;
      if (hoursChange) {
        const hours = checkWeek(week, slotMinutes);
        if (!hours.ok) return hours;
        const own = isList(record.floor) ? checkOwnWeeks(record.floor.items, slotMinutes) : null;
        if (own && !own.ok) return own;
      }
      const name = input.name === undefined ? null : checkName(input.name);
      if (name && !name.ok) return name;
      const mode = input.takesMeetingRequests === undefined ? record.bookingMode : modeFor(input.takesMeetingRequests);
      const fits = checkDisplay(record.display, { capacity, bufferMinutes, takesMeetingRequests: mode !== "instant" });
      if (!fits.ok) return fits;
      const rules = changeRules({ ...record, week: openWeek({ ...record, week }), slotMinutes, turnoverMinutes: bufferMinutes }, input.rules ?? {}, now());
      if (!rules.ok) return rules;

      // INV-01's direction: fewer places or longer turnover could leave booked times overlapping
      // past what the calendar allows, and the kernel does not check, so it is refused while anything
      // lies ahead. More places, less turnover and new hours never invalidate a booking.
      const shapeChange = capacity !== resource.capacity || bufferMinutes !== currentBuffer;
      if (capacity < resource.capacity || bufferMinutes > currentBuffer) {
        const ahead = await futureBookings(record);
        if (ahead === null) return fail(READ_FAILED);
        if (ahead > 0) {
          return fail(`Fewer places or longer turnover is refused while this calendar has ${futureBookingsLabel(ahead)}: they might no longer fit. Cancel them first, or keep the current setting.`);
        }
      }

      // The writes, each through the dashboard's own path. A failure part way says what was saved.
      const saved: string[] = [];
      const stop = (part: string, reason: string | null) =>
        fail<MyCalendar>(
          `The ${part} could not be saved${reason ? ` (${reason})` : ""}.${saved.length ? ` Saved before that: ${saved.join(", ")}.` : " Nothing was changed."}`
        );
      if (shapeChange) {
        const shape = await setOwnedCalendarShape(deps, { id: calendarId, owner, capacity, bufferMinutes }).catch(() => null);
        if (!shape?.ok) return stop("places and turnover", shape && !shape.ok ? shape.error : null);
        saved.push("places and turnover");
      }
      if (hoursChange || input.price !== undefined) {
        const hours = await saveAvailability(deps, {
          id: calendarId,
          owner,
          week,
          slotMinutes,
          priceCents: input.price === undefined ? record.priceCents : (input.price?.cents ?? null),
          currency: input.price?.currency ?? record.currency,
        }).catch(() => null);
        if (!hours?.ok) return stop("hours and price", hours && !hours.ok ? hours.error : null);
        saved.push("hours and price");
      }
      if (name?.ok && name.value !== record.name) {
        const renamed = await renameOwnedCalendar(deps, { id: calendarId, owner, name: name.value }).catch(() => null);
        if (!renamed?.ok) return stop("name", renamed && !renamed.ok ? renamed.error : null);
        saved.push("name");
      }
      if (input.takesMeetingRequests !== undefined || input.rules !== undefined) {
        const set = await setOwnedBookingRules(deps, { id: calendarId, owner, mode, change: input.rules }).catch(() => null);
        if (!set?.ok) return stop("booking rules", set?.error ?? null);
      }

      const after = deps.registry.authorizeOwner(calendarId, owner);
      if (!after) return fail(NOT_YOURS);
      return ok(view(after, { capacity, bufferAfter: bufferMinutes ? bufferMinutes * 60_000 : null }));
    },

    async delete(owner, calendarId) {
      const record = deps.registry.authorizeOwner(calendarId, owner);
      if (!record) return fail(NOT_YOURS);
      // Nobody is waiting for a booking that is made up.
      const ahead = record.example ? 0 : await futureBookings(record);
      if (ahead === null) return fail(READ_FAILED);
      if (ahead > 0) {
        return fail(`This calendar has ${futureBookingsLabel(ahead)}, so it was not deleted: nobody's booking should disappear without a word. Cancel them first, with cancel_booking or on the dashboard.`);
      }
      // Passes first: once they are revoked, no booking can arrive through one while the calendar goes.
      const revoked = await deps.revokePasses(owner, calendarId);
      if (!revoked.ok) return revoked;
      // deleteOwnedCalendar removes deltat's resource before the registry entry, so a failure leaves the
      // calendar in place and listed, which is what the answer then says.
      const removed = await deleteOwnedCalendar(deps, { id: calendarId, owner, onlyIfFree: !record.example }).catch(() => null);
      if (!removed?.ok) {
        const passes = revoked.value ? ` Its ${revoked.value} live booking pass${revoked.value === 1 ? " was" : "es were"} revoked.` : "";
        const reason = removed ? `${removed.error} So it was not deleted` : "The calendar could not be deleted just now, so it is still there";
        return fail(`${reason}.${passes} Try again in a few minutes.`);
      }
      return ok({ id: calendarId, revokedPasses: revoked.value });
    },

    async setDisplay(owner, calendarId, display) {
      const record = deps.registry.authorizeOwner(calendarId, owner);
      if (!record) return fail(NOT_YOURS);
      const resource = await deps.dt.resources.find(calendarId).catch(() => null);
      if (!resource) return fail(READ_FAILED);
      const shape = {
        capacity: resource.capacity,
        bufferMinutes: bufferMinutesOf(resource.bufferAfter),
        takesMeetingRequests: record.bookingMode !== "instant",
      };
      const fits = checkDisplay(display, shape);
      if (!fits.ok) return fits;
      const updated = deps.registry.updateOwned(calendarId, owner, { display: fits.value });
      if (!updated) return fail(NOT_YOURS);
      return ok(view(updated, resource));
    },

    async setFloor(owner, calendarId, plan, revision) {
      const set = await setFloorPlan(deps, { id: calendarId, owner, plan, revision });
      if (!set.ok) return set;
      const resource = await deps.dt.resources.find(calendarId).catch(() => null);
      return resource ? ok(view(set.value, resource)) : fail("That was saved, but the calendar could not be read back just now.");
    },

    async changePeople(owner, calendarId, change) {
      const changed = await changePeople(deps, { id: calendarId, owner, change });
      if (!changed.ok) return changed;
      const resource = await deps.dt.resources.find(calendarId).catch(() => null);
      return resource ? ok(view(changed.value, resource)) : fail("That was saved, but the calendar could not be read back just now.");
    },

    async readFloor(owner, calendarId, day) {
      const record = deps.registry.authorizeOwner(calendarId, owner);
      if (!record) return fail(NOT_YOURS);
      const { floor } = record;
      if (!floor) return fail("This calendar has no floor plan. Draw one with set_floor_plan.");
      if (isList(floor)) return fail("This calendar has a list of people or rooms instead of a floor plan. list_calendars shows it, and find_free_times what is free.");
      const read = await Promise.all([deps.dt.resources.find(calendarId), day === null ? [] : readPlaceDay(deps, calendarId, day, owner)]).catch(() => null);
      if (!read?.[0]) return fail(READ_FAILED);
      const [resource, times] = read;
      return ok({ calendar: view(record, resource), floor, times });
    },

    async close(owner, calendarId, { tables, ...when }) {
      const record = deps.registry.authorizeOwner(calendarId, owner);
      if (!record) return fail(NOT_YOURS);
      const byName = new Map(record.floor?.items.map((i) => [i.name.toLowerCase(), i.id]));
      const unknown = tables?.find((name) => !byName.has(name.trim().toLowerCase()));
      if (unknown !== undefined) {
        return fail(isList(record.floor) ? `There is no ${unknown} here, only ${record.floor.items.map((i) => i.name).join(", ")}.` : `There is no ${unknown} on the plan. get_floor_plan lists the names.`);
      }
      const items = tables && tables.flatMap((name) => byName.get(name.trim().toLowerCase()) ?? []);
      const closed = await closeForOnce(deps, { id: calendarId, owner, close: { ...when, items } }).catch(() => null);
      if (!closed) return fail("It could not be closed just now. Look at list_closed_times, then try again.");
      return closed.ok ? ok({ closed: closed.value.closed.map(closedView(record)), stillBooked: closed.value.stillBooked }) : closed;
    },

    async closedTimes(owner, calendarId) {
      const record = deps.registry.authorizeOwner(calendarId, owner);
      if (!record) return fail(NOT_YOURS);
      const closed = await closedTimes(deps.dt, record, now()).catch(() => null);
      return closed ? ok(closed.map(closedView(record))) : fail(READ_FAILED);
    },

    async openAgain(owner, calendarId, closedId) {
      return openAgain(deps, { id: calendarId, owner, closedId }).catch(() => fail("It could not be opened again just now. Look at list_closed_times, then try again."));
    },

    bookings: (owner, query) => listOwnerBookings(deps, owner, query),

    async cancelBooking(owner, calendarId, bookingId) {
      return cancelOwnedBooking(deps, { id: calendarId, owner, bookingId }).catch(() =>
        fail("It is not certain that this booking was cancelled. Look at list_bookings, then try again.")
      );
    },

    async setListing(owner, calendarId, listing) {
      const set = setOwnedCalendarListing(deps, { id: calendarId, owner, listing });
      if (!set.ok) return set;
      const resource = await deps.dt.resources.find(calendarId).catch(() => null);
      return resource ? ok(view(set.value, resource)) : fail("That was saved, but the calendar could not be read back just now.");
    },
  };
}
