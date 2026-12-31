import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ALLOWED_SLOT_MINUTES } from "./bookable-service";
import { BookingRulesInput } from "./booking-rules";
import { calendarGuide } from "./calendar-guide";
import { FloorPlanArg, describeFloorPlan, toFloorPlanInput } from "./floor-plan-mcp";
import { describeInstant, describeSpan } from "./meeting-request-service";
import { BUFFER_RULE, CAPACITY_RULE, MAX_BUFFER_MINUTES, MAX_CALENDARS_PER_OWNER, MAX_CAPACITY, type ClosedView, type CreateCalendarInput, type MyCalendar, type MyCalendarsService, type PriceInput } from "./my-calendars";
import { DEFAULT_DISPLAY, DISPLAY_NAMES, DISPLAYS } from "./calendar-displays";
import { KIND_NAMES, MAX_PLACE_LENGTH } from "./listings";
import { isList } from "./people-list";
import { describePeople, peopleArgs, toAdded, toListChange } from "./people-mcp";
import { fromWeek, toWeek } from "./weekly-hours";
import type { MeetingsCaller } from "./meetings-mcp";

// The calendar tools on the hosted server: the caller's own calendars, and creating, changing and
// deleting them, plus the guide to modelling a business as calendars. The website's create form sends
// the same arguments (CreateCalendarArgs), so a calendar is described and checked one way.

const ok = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });
const refused = (message: string) => ({
  content: [{ type: "text" as const, text: JSON.stringify({ error: "REFUSED", message }) }],
  isError: true,
});

export const CALENDAR_INSTRUCTIONS =
  "Create calendars with create_calendar, change them with update_calendar, delete them with delete_calendar, and find yours with list_my_calendars. For a restaurant, cinema or anything where people pick their table or seat, pass a floor_plan to create_calendar, or draw it later with set_floor_plan. For several people or rooms on one page, such as a practice with three doctors, pass people_or_rooms; change them with change_people_or_rooms. Before creating calendars for a business, call how_to_model_calendars.";

const Block = z.strictObject({
  from: z.string().max(5).describe("Opening time, HH:MM in the calendar's time zone, e.g. 09:00"),
  to: z
    .string()
    .max(5)
    .describe("Closing time, HH:MM, after from, e.g. 17:00. Hours past midnight are two blocks: to 24:00, then from 00:00 on the next day"),
});
const Day = z.array(Block).max(6).optional();
export const WeeklyHours = z
  .strictObject({ sunday: Day, monday: Day, tuesday: Day, wednesday: Day, thursday: Day, friday: Day, saturday: Day })
  .describe("Opening hours per weekday, blocks not overlapping; leave a day out to keep it closed");
const PEOPLE = peopleArgs(WeeklyHours);

const describeCalendar = (c: MyCalendar) => ({
  calendar_id: c.id,
  name: c.name,
  timezone: c.timezone,
  weekly_hours: fromWeek(c.week),
  slot_minutes: c.slotMinutes,
  takes_meeting_requests: c.takesMeetingRequests,
  booking_rules: c.rules,
  ...(c.nobodyCanBook !== null && { nobody_can_book: c.nobodyCanBook }),
  capacity: c.capacity,
  buffer_minutes: c.bufferMinutes,
  price: c.price && { amount: c.price.cents / 100, currency: c.price.currency },
  display: c.display,
  floor_plan: c.floor && !isList(c.floor) ? { tables_or_seats: c.floor.items.length, revision: c.floor.revision } : null,
  ...(isList(c.floor) && { people_or_rooms: describePeople(c.floor) }),
  search_listing: c.listing && { kind: c.listing.kind, place: c.listing.place, latitude: c.listing.lat, longitude: c.listing.lon, website: c.listing.website ?? null },
  booking_link: c.bookingLink,
  // Only on one brought over from elsewhere that nobody can book on yet; switch_import opens it.
  ...(c.notOpenYet && { open: false }),
  // Made up, for its owner to look around in: nobody else can see it, and its bookings are nobody's.
  ...(c.example && { example: true }),
  created_at: new Date(c.createdAt).toISOString(),
});

const describeClosed = (c: ClosedView) => ({
  closed_id: c.id,
  // Both ends with their day: it can be a week long.
  from: describeInstant(c.start, c.timezone),
  until: describeInstant(c.end, c.timezone),
  table_or_seat: c.table ?? "everything",
});

const Display = z
  .enum(DISPLAY_NAMES)
  .describe(`How the public booking page looks: ${DISPLAY_NAMES.map((d) => `${d} (${DISPLAYS[d].pick})`).join("; ")}`);

const CalendarId = z.string().max(64).describe("The calendar's id; list_my_calendars shows yours");
const SlotMinutes = z.number().int().describe(`Length of one booking: ${ALLOWED_SLOT_MINUTES.join(", ")} minutes`);
const Capacity = z
  .number(CAPACITY_RULE)
  .int(CAPACITY_RULE)
  .describe(`How many bookings can overlap, 1 to ${MAX_CAPACITY}. For N identical tables or places, capacity = N`);
const BufferMinutes = z.number(BUFFER_RULE).int(BUFFER_RULE).describe(`Minutes kept free after each booking, 0 to ${MAX_BUFFER_MINUTES}`);
const TakesRequests = z
  .union([z.boolean(), z.literal("when_soon")])
  .describe(
    'true: people ask and nothing is booked until the owner approves. false: people book free slots directly. "when_soon": the owner approves only what starts within booking_rules.askWithinHours, and people book everything later directly'
  );
const BookingRulesArg = BookingRulesInput.describe(
  "What people may book, how many, how far ahead, until when they can cancel, and what they have to tell. Give only the rules that change. They do not bind the owner on their own calendar, and bookings already made stay as they are"
);

const Price = z
  .strictObject({
    amount: z.number("Write the price as a number, for example 25 or 12.50.").min(0, "A price cannot be below 0.").describe("For one booking, e.g. 25 or 12.5"),
    currency: z.string().length(3).optional().describe("EUR, USD, GBP and the like. Defaults to the calendar's own, EUR on a new one"),
  })
  .nullable();
const toPrice = (price: z.infer<typeof Price>): PriceInput | null => price && { cents: Math.round(price.amount * 100), currency: price.currency };

export const CreateCalendarArgs = z.strictObject({
  name: z.string().max(60).describe("What people see, e.g. \"Consultations\" or \"Tables for 4\"; at most 60 characters"),
  timezone: z.string().max(64).describe("Place-based IANA time zone the hours are in, e.g. Europe/Berlin or America/New_York, or UTC"),
  slot_minutes: SlotMinutes.optional().describe(`Length of one booking: ${ALLOWED_SLOT_MINUTES.join(", ")} minutes. Defaults to 30`),
  weekly_hours: WeeklyHours.optional(),
  takes_meeting_requests: TakesRequests.optional(),
  booking_rules: BookingRulesArg.optional(),
  capacity: Capacity.optional(),
  buffer_minutes: BufferMinutes.optional(),
  price: Price.optional().describe("Leave out when booking is free"),
  floor_plan: FloorPlanArg.optional(),
  people_or_rooms: PEOPLE.onCreate.optional(),
  display: Display.optional().describe(`How the public booking page looks. Defaults to ${DEFAULT_DISPLAY}; how_to_model_calendars lists the views`),
});
export type CreateCalendarArgs = z.infer<typeof CreateCalendarArgs>;

export const toCreateInput = (args: CreateCalendarArgs): CreateCalendarInput => ({
  name: args.name,
  timezone: args.timezone,
  slotMinutes: args.slot_minutes,
  week: args.weekly_hours && toWeek(args.weekly_hours),
  takesMeetingRequests: args.takes_meeting_requests,
  rules: args.booking_rules,
  capacity: args.capacity,
  bufferMinutes: args.buffer_minutes,
  price: args.price && toPrice(args.price),
  floor: args.floor_plan && toFloorPlanInput(args.floor_plan),
  people: args.people_or_rooms && toAdded(args.people_or_rooms),
  display: args.display,
});

const AFTER_PLAN =
  "People pick a table or seat at the booking_link, and each one also has its own link: the same address with its id at the end. Look at the page once, or show it to the person: is everything where it really stands?";
const AFTER_PEOPLE =
  "People pick somebody, or anyone who is free, at the booking_link, and each one also has their own link: the same address with their id at the end. When one is away for a day, use close_for_once with their name.";

export function registerCalendarTools(server: McpServer, calendars: MyCalendarsService, caller: MeetingsCaller): void {
  server.registerTool(
    "list_my_calendars",
    {
      title: "My calendars",
      description:
        "Use this when you own calendars and need a calendar_id (for create_booking_pass, list_meeting_requests, update_calendar or delete_calendar), or want to read back how one is set up: it lists the calendars you own, each with its name, time zone, weekly_hours, slot length (slot_minutes), how many bookings can overlap (capacity), turnover after each booking (buffer_minutes), whether it takes meeting requests, its booking_rules (how many, how far ahead, until when people can cancel, what they are asked), nobody_can_book when those rules leave no time to book (tell the owner), its price, how its booking page looks (display), how many tables or seats its floor_plan has (null without one; get_floor_plan shows it), its people_or_rooms with their own weekly_hours where it has a list of them, what search shows (search_listing, null when only people with the link can find it), its public booking_link, and when it was created. Only your own calendars are listed; anyone else gets an empty list.",
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {},
    },
    async () => {
      const listed = await calendars.list(caller.principalId);
      return listed.ok ? ok({ calendars: listed.value.map(describeCalendar) }) : refused(listed.error);
    }
  );

  server.registerTool(
    "create_calendar",
    {
      title: "Create a calendar",
      description:
        `Use this to create a calendar for the signed-in person: one thing that can be booked, such as a person, a room, a table or a machine. It belongs to their account; nobody else can see or change it. Give it a name and a place-based time zone; opening hours default to monday to friday, 09:00 to 17:00. For identical places that can be booked at the same time (a class of 12, five bikes), set capacity; for time to reset after each booking, set buffer_minutes. When people pick their own table or seat, pass a floor_plan: one calendar is then the whole restaurant or one cinema screen, and every table or seat on it is booked by itself. When several people or rooms can each be booked on one page (a practice's doctors, a salon, a garage's lifts, courts), pass people_or_rooms, each with hours of their own where they differ. When the person has limits or needs to know something from their guests, set booking_rules. For a business, call how_to_model_calendars first. It returns the calendar as list_my_calendars shows it, with its booking_link to share. Next: share the booking_link, or create_booking_pass to let one person's agent book directly. One account can have up to ${MAX_CALENDARS_PER_OWNER} calendars; change one with update_calendar, remove one with delete_calendar.`,
      inputSchema: CreateCalendarArgs.shape,
    },
    async (args) => {
      const made = await calendars.create(caller.principalId, toCreateInput(args), caller.contact);
      if (!made.ok) return refused(made.error);
      if (made.value.floor) return ok({ ...describeCalendar(made.value), next: isList(made.value.floor) ? AFTER_PEOPLE : AFTER_PLAN });
      return ok({
        ...describeCalendar(made.value),
        next: "Share the booking_link, or call create_booking_pass with this calendar_id to let one person's agent book directly. Only people with the link can find it; list_calendar_in_search opens it to strangers, if the person wants that.",
      });
    }
  );

  server.registerTool(
    "update_calendar",
    {
      title: "Change a calendar",
      description:
        "Use this when you own a calendar and want to change its name, weekly hours, slot length, places at the same time (capacity), turnover (buffer_minutes), price, whether it takes meeting requests, or its booking_rules (limits per person, day and week, how far ahead, until when people can cancel, what they are asked). Pass only what changes; tables and seats are changed with set_floor_plan, people or rooms with change_people_or_rooms. weekly_hours here are those of everybody on a list who has none of their own. Bookings already made stay booked, even outside new hours. Fewer places or longer turnover is refused while the calendar has future bookings, because they might no longer fit. Only the calendar's owner can change it; it returns the calendar as list_my_calendars shows it.",
      inputSchema: {
        calendar_id: CalendarId,
        name: z.string().max(60).optional().describe("The new name; at most 60 characters"),
        weekly_hours: WeeklyHours.optional().describe("The whole new week: it replaces the old hours. Days left out are closed"),
        slot_minutes: SlotMinutes.optional(),
        capacity: Capacity.optional(),
        buffer_minutes: BufferMinutes.optional(),
        takes_meeting_requests: TakesRequests.optional(),
        booking_rules: BookingRulesArg.optional(),
        price: Price.optional().describe("The new price; null makes booking free"),
      },
    },
    async ({ calendar_id, name, weekly_hours, slot_minutes, capacity, buffer_minutes, takes_meeting_requests, booking_rules, price }) => {
      const updated = await calendars.update(caller.principalId, calendar_id, {
        name,
        week: weekly_hours ? toWeek(weekly_hours) : undefined,
        slotMinutes: slot_minutes,
        capacity,
        bufferMinutes: buffer_minutes,
        takesMeetingRequests: takes_meeting_requests,
        rules: booking_rules,
        price: price && toPrice(price),
      });
      return updated.ok ? ok(describeCalendar(updated.value)) : refused(updated.error);
    }
  );

  server.registerTool(
    "change_people_or_rooms",
    {
      title: "Add, change or remove people or rooms",
      description:
        "Use this when you own a calendar and somebody starts, leaves, is renamed or works other days, or a room is added: add, change and remove go in one call, and everybody not named stays as they are. Somebody's own weekly_hours may lie outside the calendar's, such as one person's Saturday, and nobody else opens then. A calendar without a list gets one with the first add; it must not have bookings of its own to come. Bookings already made stay, also outside new hours. Removing somebody who has bookings to come is refused: close their days with close_for_once, and cancel or wait for those bookings first. For one day off, use close_for_once and not this. It returns the calendar as list_my_calendars shows it.",
      inputSchema: { calendar_id: CalendarId, ...PEOPLE.onChange },
    },
    async ({ calendar_id, ...change }) => {
      const changed = await calendars.changePeople(caller.principalId, calendar_id, toListChange(change));
      return changed.ok ? ok(describeCalendar(changed.value)) : refused(changed.error);
    }
  );

  server.registerTool(
    "set_floor_plan",
    {
      title: "Draw the tables or seats",
      description:
        "Use this when you own a calendar where people pick their own table, seat or spot, to draw what there is and where it stands, or to change that drawing. People then see the plan on the booking page, coloured by what is free, and book one table or seat, or several together. The whole plan is replaced: call get_floor_plan first when there is one, and send everything back with your change. A table or seat keeps its bookings as long as its name (or id) stays. One that is left out is removed, which is refused while it is held or has future bookings. All of them share the calendar's opening hours, slot length and turnover. Make it look like the real place: ask the person for the layout, or read it off a photo or sketch they give you. The same plan can be moved around by hand on the calendar's dashboard page. floor_plan null, with the revision from get_floor_plan, removes the plan, and people book the calendar itself again.",
      inputSchema: {
        calendar_id: CalendarId,
        floor_plan: FloorPlanArg.nullable(),
        revision: z.number().optional().describe("Only with floor_plan null: the revision of the plan to remove, from get_floor_plan"),
      },
    },
    async ({ calendar_id, floor_plan, revision }) => {
      const set = await calendars.setFloor(caller.principalId, calendar_id, floor_plan && toFloorPlanInput(floor_plan), revision);
      if (!set.ok) return refused(set.error);
      return ok({ ...describeCalendar(set.value), ...(floor_plan && { next: AFTER_PLAN }) });
    }
  );

  server.registerTool(
    "get_floor_plan",
    {
      title: "See the tables or seats",
      description:
        "Use this when you own a calendar with a floor plan and want to read or change it, or to see what is taken on a day. It returns the plan as set_floor_plan takes it, with the id of every table or seat and the revision. Rows come back seat by seat. With a day it also lists each time still to come that day, how many tables or seats are free then and the names of those that are not. list_bookings says who booked.",
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {
        calendar_id: CalendarId,
        day: z.iso.date().optional().describe("YYYY-MM-DD, by the calendar's clock"),
      },
    },
    async ({ calendar_id, day }) => {
      const read = await calendars.readFloor(caller.principalId, calendar_id, day ?? null);
      if (!read.ok) return refused(read.error);
      const { calendar, floor, times } = read.value;
      return ok({
        calendar_id,
        booking_link: calendar.bookingLink,
        floor_plan: describeFloorPlan(floor),
        ...(day !== undefined && {
          times: times.map((t) => ({
            start: new Date(t.start).toISOString(),
            when: describeSpan(t.start, t.end, calendar.timezone),
            free: t.free.length,
            not_free: floor.items.filter((i) => !t.free.includes(i.id)).map((i) => i.name),
          })),
        }),
      });
    }
  );

  server.registerTool(
    "close_for_once",
    {
      title: "Close a day, some hours or a table for once",
      description:
        "Use this when you own a calendar and it, or some of its tables, seats, people or rooms, cannot be booked for once: a holiday, a private party, a broken table, somebody ill. The weekly hours and the floor plan stay as they are, so nothing has to be set back afterwards. Bookings already made stay and are not cancelled: still_booked says how many there are in that time, counting one that somebody is just booking, list_bookings shows them, and cancel_booking cancels one if it has to go. Undo it with open_again. For hours that change every week, use update_calendar.",
      inputSchema: {
        calendar_id: CalendarId,
        day: z.iso.date().describe("The day, or the first of several, YYYY-MM-DD by the calendar's clock"),
        last_day: z.iso.date().optional().describe("The last day when it is several whole days, for example a holiday"),
        from: z.string().max(5).optional().describe("HH:MM, to close only some hours of the one day; give to as well. Left out: the whole day, an evening past midnight included"),
        to: z.string().max(5).optional().describe("HH:MM. Earlier than from means the next day"),
        tables_or_seats: z.array(z.string().max(60)).max(300).optional().describe("Only these, by their names on the floor plan or among the people_or_rooms. Left out: everything"),
      },
    },
    async ({ calendar_id, day, last_day, from, to, tables_or_seats }) => {
      if ((from === undefined) !== (to === undefined)) return refused("Give both from and to, or leave out both to close the whole day.");
      const hours = from === undefined || to === undefined ? null : { from, to };
      const closed = await calendars.close(caller.principalId, calendar_id, { tables: tables_or_seats ?? null, fromDay: day, toDay: last_day ?? day, hours });
      return closed.ok ? ok({ closed: closed.value.closed.map(describeClosed), still_booked: closed.value.stillBooked }) : refused(closed.error);
    }
  );

  server.registerTool(
    "list_closed_times",
    {
      title: "See what is closed for once",
      description: "Use this when you own a calendar and want to see the days, hours or tables closed with close_for_once that are not over, each with the closed_id open_again takes.",
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: { calendar_id: CalendarId },
    },
    async ({ calendar_id }) => {
      const closed = await calendars.closedTimes(caller.principalId, calendar_id);
      return closed.ok ? ok({ closed: closed.value.map(describeClosed) }) : refused(closed.error);
    }
  );

  server.registerTool(
    "open_again",
    {
      title: "Open again what was closed for once",
      description: "Use this when you own a calendar and something closed with close_for_once can be booked after all. The weekly hours count for that time again.",
      inputSchema: { calendar_id: CalendarId, closed_id: z.string().max(64).describe("From close_for_once or list_closed_times") },
    },
    async ({ calendar_id, closed_id }) => {
      const opened = await calendars.openAgain(caller.principalId, calendar_id, closed_id);
      return opened.ok ? ok({ open_again: true }) : refused(opened.error);
    }
  );

  server.registerTool(
    "delete_calendar",
    {
      title: "Delete a calendar",
      description:
        "Use this when you own a calendar that should go, for example one created by mistake. It is refused while the calendar has future bookings (the answer says how many), so nobody's booking disappears; those are cancelled first, with cancel_booking or on the dashboard. It is also refused for the few minutes in which somebody is booking a time on it. Deleting it revokes its live booking passes, takes its booking page down, and frees a place under the account's calendar limit. It cannot be undone. Only the calendar's owner can delete it.",
      annotations: { destructiveHint: true },
      inputSchema: { calendar_id: CalendarId },
    },
    async ({ calendar_id }) => {
      const deleted = await calendars.delete(caller.principalId, calendar_id);
      return deleted.ok
        ? ok({ deleted: true, calendar_id: deleted.value.id, booking_passes_revoked: deleted.value.revokedPasses })
        : refused(deleted.error);
    }
  );

  server.registerTool(
    "set_calendar_display",
    {
      title: "Change how a calendar's booking page looks",
      description: `Use this when you own a calendar and want its public booking page (booking_link) to show a different view. The views are: ${DISPLAY_NAMES.join(
        ", "
      )}; how_to_model_calendars says which example each one is and when to pick it. A view that cannot show this calendar is refused with the reason. Only the calendar's owner can change it.`,
      inputSchema: { calendar_id: CalendarId, display: Display },
    },
    async ({ calendar_id, display }) => {
      const set = await calendars.setDisplay(caller.principalId, calendar_id, display);
      return set.ok ? ok(describeCalendar(set.value)) : refused(set.error);
    }
  );

  server.registerTool(
    "list_calendar_in_search",
    {
      title: "Let people find a calendar",
      description:
        "Use this when a calendar's owner wants strangers to find it on the search page and through search_bookable. A new calendar is not in search: only people with its booking_link reach it. Listing it publishes its name, place, price and free times to anyone, so do it only when the person asked for it, and tell them what becomes public. One brought over from an old calendar is found once switch_import has opened it. Take it out again with remove_calendar_from_search. Only the calendar's owner can do this.",
      inputSchema: {
        calendar_id: CalendarId,
        kind: z.enum(KIND_NAMES).describe("What people book there; pick the closest. A restaurant with a floor plan is food/restaurant-table"),
        place: z.string().max(MAX_PLACE_LENGTH).describe("Where it is, in the words people read, e.g. \"Sporthalle Süd, Cologne\""),
        latitude: z.number().describe("Its position; kept to about 100 m. For a home address, the middle of the neighbourhood is enough"),
        longitude: z.number(),
        website: z
          .string()
          .max(260)
          .optional()
          .describe("The place's own website, e.g. tennisclub.de. Only with it do searches on other servers show the calendar, and only once that website's front page links to the booking_link. Leave out to be found on this site alone"),
      },
    },
    async ({ calendar_id, kind, place, latitude, longitude, website }) => {
      const listed = await calendars.setListing(caller.principalId, calendar_id, { kind, place, lat: latitude, lon: longitude, website });
      return listed.ok ? ok(describeCalendar(listed.value)) : refused(listed.error);
    }
  );

  server.registerTool(
    "remove_calendar_from_search",
    {
      title: "Take a calendar out of search",
      description:
        "Use this when a calendar's owner no longer wants strangers to find it. It disappears from search at once and its place is deleted. The calendar, its bookings and its booking_link stay as they are. Only the calendar's owner can do this.",
      annotations: { idempotentHint: true },
      inputSchema: { calendar_id: CalendarId },
    },
    async ({ calendar_id }) => {
      const removed = await calendars.setListing(caller.principalId, calendar_id, null);
      return removed.ok ? ok(describeCalendar(removed.value)) : refused(removed.error);
    }
  );

  server.registerTool(
    "how_to_model_calendars",
    {
      title: "How to model calendars",
      description:
        "Use this before creating calendars for a business or anything bigger than one person's diary: a short guide to what a calendar is, when to use separate calendars or capacity, turnover, opening hours and time zones, meeting requests and booking passes, how calendars are kept apart between accounts, a team in one account, the booking page views, and every example on delt.at (appointments, restaurant tables, hotel rooms, classes, parking, seat maps, group times) with how its resources are organised and the exact create_calendar calls, each marked with what the MCP can build today.",
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {},
    },
    async () => ok(calendarGuide())
  );
}
