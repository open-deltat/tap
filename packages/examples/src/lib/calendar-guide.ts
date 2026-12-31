import { ALLOWED_SLOT_MINUTES } from "./bookable-service";
import { MAX_QUESTIONS } from "./booking-questions";
import { CEILINGS, DEFAULT_RULES, rulesInWords } from "./booking-rules";
import { MAX_BUFFER_MINUTES, MAX_CAPACITY, MAX_CALENDARS_PER_OWNER } from "./my-calendars";
import { DISPLAY_NAMES, DISPLAYS, NOT_YET } from "./calendar-displays";
import { restaurantPlan, screenPlan } from "./example-plans";
import { MAX_LISTED } from "./people-list";
import { LIMITS } from "./site-limits";
import type { ExampleId } from "../examples/config";
import type { DaySchedule } from "../actions/schedule-window";
import type { WeekHours } from "../examples/builder/schedule";
import * as airline from "../examples/airline/structure";
import * as availability from "../examples/availability/structure";
import * as builder from "../examples/builder/structure";
import * as cinema from "../examples/cinema/structure";
import * as gym from "../examples/gym/structure";
import * as hotel from "../examples/hotel/structure";
import * as live from "../examples/live/structure";
import * as meet from "../examples/meet/structure";
import * as parking from "../examples/parking/structure";
import * as restaurant from "../examples/restaurant/structure";
import * as stadium from "../examples/stadium/structure";
import * as theater from "../examples/theater/structure";
import { CHECK_IN_HOUR, CHECK_OUT_HOUR } from "../examples/hotel/policy";

// What how_to_model_calendars returns: how to organise a business as calendars, told through the
// examples on delt.at. Every example's shape is read from the same structure module its seed builds
// it from, so the guide cannot drift from the examples; and every create_calendar call an entry
// offers is one the endpoint test runs, so it cannot promise a call that fails.

const DAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
type Day = (typeof DAY_NAMES)[number];
type WeeklyHours = Partial<Record<Day, { from: string; to: string }[]>>;

/** An example zone for the calls; the guide tells the agent to use the business's own. */
const ZONE = "Europe/Berlin";
const MORNING = [{ from: "08:00", to: "12:00" }];

export interface GuideStep {
  readonly tool: string;
  readonly arguments: Record<string, unknown>;
}

export interface ExampleGuide {
  /** The example's id on delt.at (/demos/<id>). */
  readonly example: ExampleId;
  readonly title: string;
  readonly what: string;
  /** How its resources are organised, top down. */
  readonly organised: readonly string[];
  readonly settings: string;
  /** Whether create_calendar can build this today: fully, as a flatter version, or not at all. */
  readonly mcp_can_build: "yes" | "partly" | "no";
  /** The calls that build what can be built, in order. Empty when nothing can be. */
  readonly steps: readonly GuideStep[];
  /** What the MCP cannot do yet for this example. */
  readonly cannot_yet: string | null;
}

const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

const MIDNIGHT = 24 * 60;

/** A seed schedule as create_calendar's weekly_hours. A block past midnight is two: the rest is the next day's. */
const weeklyHours = (schedule: DaySchedule): WeeklyHours => {
  const blocks = (dow: number) => (schedule[dow] ?? []).map((s) => ({ from: s.h * 60 + s.m, to: s.h * 60 + s.m + s.dur }));
  return Object.fromEntries(
    DAY_NAMES.flatMap((day, dow) => {
      const fromDayBefore = blocks((dow + 6) % 7).filter((b) => b.to > MIDNIGHT).map((b) => ({ from: 0, to: b.to - MIDNIGHT }));
      const own = blocks(dow).map((b) => ({ from: b.from, to: Math.min(b.to, MIDNIGHT) }));
      const all = [...fromDayBefore, ...own];
      return all.length ? [[day, all.map((b) => ({ from: hhmm(b.from), to: hhmm(b.to) }))]] : [];
    })
  );
};

/** The builder's week shape (dow -> [{start, end}]) as weekly_hours. */
const fromWeek = (week: WeekHours): WeeklyHours =>
  Object.fromEntries(DAY_NAMES.flatMap((day, dow) => (week[dow]?.length ? [[day, week[dow].map((r) => ({ from: r.start, to: r.end }))]] : [])));

/** Every block's length, when they all agree; null when they differ. */
const lengthOf = (schedule: DaySchedule): number | null => {
  const lengths = new Set(Object.values(schedule).flatMap((shows) => shows.map((s) => s.dur)));
  const [only] = [...lengths];
  return lengths.size === 1 && only !== undefined ? only : null;
};

const slotFits = (minutes: number) => ALLOWED_SLOT_MINUTES.includes(minutes);

const create = (args: Record<string, unknown>): GuideStep => ({ tool: "create_calendar", arguments: { timezone: ZONE, ...args } });

const seats = (rows: readonly unknown[], numbers: readonly unknown[]) => rows.length * numbers.length;

function restaurantGuide(): ExampleGuide {
  return {
    example: "restaurant",
    title: "Restaurant tables",
    what: `${restaurant.NAME}: tables of different sizes in three rooms, plus a walk-up bar.`,
    organised: [
      "The restaurant is one calendar with a floor plan. Every table on it is booked by itself and shares the restaurant's hours.",
      ...restaurant.SECTIONS.map((s) => `${s.name}, a label on the plan: ${s.tables.map((t) => `${t.name} for ${t.maxGuests}`).join(", ")}.`),
      `The bar is a label with a row of ${restaurant.BAR.capacity} stools, each for one person.`,
    ],
    settings: `${restaurant.SEATING_MINUTES}-minute seatings, ${restaurant.TURNOVER_MINUTES} minutes to reset a table, open every day 11:00 to 22:00.`,
    mcp_can_build: "yes",
    steps: [
      create({
        name: restaurant.NAME,
        slot_minutes: restaurant.SEATING_MINUTES,
        buffer_minutes: restaurant.TURNOVER_MINUTES,
        weekly_hours: weeklyHours(restaurant.SERVICE_HOURS),
        floor_plan: restaurantPlan(),
      }),
    ],
    cannot_yet: `A party books up to ${CEILINGS.together} tables or stools together, by default never more than a quarter of the place (booking_rules.mostTogether), and picks them itself: which tables go well together cannot be set.`,
  };
}

function gymGuide(): ExampleGuide {
  const buildable = gym.COURSES.filter((c) => {
    const len = lengthOf(c.schedule);
    return len !== null && slotFits(len);
  });
  const left = gym.COURSES.filter((c) => !buildable.includes(c));
  return {
    example: "gym",
    title: "Classes with places",
    what: `${gym.NAME}: weekly classes, each with a fixed number of places.`,
    organised: [
      "The studio is the top calendar; each class is a calendar under it.",
      ...gym.COURSES.map((c) => `${c.name}: one calendar with ${c.capacity} places, open only at its class times.`),
    ],
    settings: "A class calendar is open only during its classes, and its capacity is the number of places, so the hour stays bookable until it is full.",
    mcp_can_build: left.length === 0 ? "yes" : "partly",
    steps: buildable.map((c) => {
      const len = lengthOf(c.schedule) ?? 60;
      return create({ name: c.name, capacity: c.capacity, slot_minutes: len, weekly_hours: weeklyHours(c.schedule) });
    }),
    cannot_yet: `The studio above the classes (sub-calendars) cannot be built through the MCP yet, so each class is its own calendar. ${left
      .map((c) => `${c.name} (${lengthOf(c.schedule) ?? "mixed"} minutes)`)
      .join(", ")} cannot be created: the slot length is ${ALLOWED_SLOT_MINUTES.join(", ")} minutes.`,
  };
}

function parkingGuide(): ExampleGuide {
  const zones = parking.FLOORS.flatMap((f) => f.zones.map((z) => ({ ...z, floor: f.name })));
  const hours = weeklyHours(parking.ALWAYS_OPEN);
  return {
    example: "parking",
    title: "Parking zones",
    what: `${parking.NAME}: zones on ${parking.FLOORS.length} floors, each with a number of spots.`,
    organised: [
      "The garage is the top calendar; each floor is a calendar under it, with no places of its own.",
      ...parking.FLOORS.map((f) => `${f.name}: ${f.zones.map((z) => `${z.name} with ${z.capacity} spots`).join(", ")}; each zone is one calendar.`),
    ],
    settings: `One-hour bookings, open around the clock. A car takes one spot in a zone; the zone is full when all its spots are taken.`,
    mcp_can_build: "partly",
    steps: zones.map((z) => create({ name: `${z.name} (${z.floor})`, capacity: z.capacity, slot_minutes: parking.SLOT_MINUTES, weekly_hours: hours })),
    cannot_yet: "Floors above the zones (sub-calendars) cannot be built through the MCP yet, so each zone is its own calendar.",
  };
}

function meetGuide(): ExampleGuide {
  return {
    example: "meet",
    title: "When is a group free",
    what: `${meet.FRIENDS.length} friends looking for an evening they are all free.`,
    organised: [
      `One calendar per person (${meet.FRIENDS.map((f) => f.name).join(", ")}); no calendar above them.`,
      "Each is open in the evenings and closed on the evening that person is always busy.",
    ],
    settings: `${meet.SLOT_MINUTES}-minute slots; each person has their own evening hours.`,
    mcp_can_build: "partly",
    steps: meet.FRIENDS.map((f) =>
      create({
        name: f.name,
        slot_minutes: meet.SLOT_MINUTES,
        weekly_hours: Object.fromEntries(
          DAY_NAMES.flatMap((day, dow) => (f.busyDows.includes(dow) ? [] : [[day, [{ from: hhmm(f.open[0] * 60), to: hhmm(f.open[1] * 60) }]]]))
        ),
      })
    ),
    cannot_yet:
      "The calendars can be created, but finding the time all of them share is not a tool on the MCP yet (find_meeting_times looks at one calendar). Evenings away are set afterwards with close_for_once.",
  };
}

function hotelGuide(): ExampleGuide {
  return {
    example: "hotel",
    title: "Hotel rooms",
    what: `${hotel.NAME}: rooms booked for one or more nights.`,
    organised: [
      "The hotel is the top calendar; each room type is a calendar under it.",
      ...hotel.ROOM_TYPES.map((t) => `${t.name}: one calendar with capacity ${t.capacity}, the number of rooms of that type.`),
    ],
    settings: `A stay runs from check-in at ${CHECK_IN_HOUR}:00 to check-out at ${CHECK_OUT_HOUR}:00 on the last day.`,
    mcp_can_build: "no",
    steps: [],
    cannot_yet: `The MCP cannot build this shape yet: a stay lasts nights, and the longest booking create_calendar offers is ${Math.max(...ALLOWED_SLOT_MINUTES)} minutes. Room types under a hotel (sub-calendars) are not available either.`,
  };
}

/** Every screen of the cinema: its own calendar, its own showings, the same seats. */
const screenSteps = (screens: typeof cinema.SCREENS): GuideStep[] =>
  screens.map((s, i) =>
    create({
      name: `Screen ${i + 1}: ${s.film}`,
      slot_minutes: cinema.RUNTIME,
      buffer_minutes: cinema.BUFFER_MINUTES,
      price: { amount: s.price },
      weekly_hours: weeklyHours(cinema.showtimes(s.firstShow)),
      floor_plan: screenPlan(),
    })
  );

/** A venue whose show is longer than the longest booking. */
function longShowGuide(example: ExampleId, title: string, what: string, organised: string[], settings: string, minutes: number): ExampleGuide {
  return {
    example,
    title,
    what,
    organised,
    settings,
    mcp_can_build: "no",
    steps: [],
    cannot_yet: `The seats can be drawn as a floor plan, but ${minutes} minutes is not one of the slot lengths (${ALLOWED_SLOT_MINUTES.join(", ")}).`,
  };
}

const GUIDES: Record<ExampleId, () => ExampleGuide> = {
  availability: () => ({
    example: "availability",
    title: "Appointments",
    what: `${availability.NAME}: one person's appointments, open hours minus what is booked.`,
    organised: ["One calendar for one person; no calendar above or below it."],
    settings: `${availability.SLOT_MINUTES}-minute appointments, Monday to Friday 09:00 to 17:00, with ${availability.DAYS_OFF.length} whole days off.`,
    mcp_can_build: "yes",
    steps: [create({ name: availability.NAME, slot_minutes: availability.SLOT_MINUTES, weekly_hours: weeklyHours(availability.OFFICE_HOURS) })],
    cannot_yet: "Days off are not part of create_calendar: set them afterwards with close_for_once.",
  }),
  builder: () => ({
    example: "builder",
    title: "Weekly hours",
    what: "One calendar whose weekly opening hours its owner sets once.",
    organised: ["One calendar; its hours repeat every week."],
    settings: `${builder.SLOT_MINUTES}-minute slots, weekday hours to start with.`,
    mcp_can_build: "yes",
    steps: [create({ name: "Weekly hours", slot_minutes: builder.SLOT_MINUTES, weekly_hours: fromWeek(builder.DEFAULT_WEEK) })],
    cannot_yet: null,
  }),
  meet: meetGuide,
  gym: gymGuide,
  restaurant: restaurantGuide,
  parking: parkingGuide,
  hotel: hotelGuide,
  stadium: () => ({
    example: "stadium",
    title: "Stadium tickets",
    what: `${stadium.NAME}: ${stadium.TIERS.reduce((n, t) => n + t.places, 0).toLocaleString("en-US")} places in tiers of blocks.`,
    organised: [
      "The stadium is the top calendar; each tier is a calendar under it, and each block a calendar under its tier.",
      ...stadium.TIERS.map((t) =>
        t.assigned
          ? `${t.name}: ${t.sections} boxes, each reserved outright (capacity 1).`
          : `${t.name}: ${t.sections} blocks with ${t.places.toLocaleString("en-US")} seats between them; a block's capacity is its number of seats.`
      ),
    ],
    settings: `Events of ${stadium.EVENT_DUR} minutes, twice a day.`,
    mcp_can_build: "no",
    steps: [],
    cannot_yet: `The MCP cannot build this shape yet: it needs blocks under tiers (sub-calendars), more than ${MAX_CALENDARS_PER_OWNER} calendars, capacities above ${MAX_CAPACITY}, and ${stadium.EVENT_DUR}-minute bookings.`,
  }),
  airline: () =>
    longShowGuide(
      "airline",
      "Flight seats",
      `${airline.FLIGHTS.length} flights, each sold seat by seat.`,
      [
        "Each flight is a top calendar; each cabin is a calendar under it; each seat is a calendar under its cabin, with capacity 1.",
        ...airline.FLIGHTS[0].cabins.map((c) => `${c.name}: rows ${c.rows[0]} to ${c.rows[c.rows.length - 1]}, seats ${c.seats.join(" ")} (${seats(c.rows, c.seats)} seats).`),
      ],
      `Every seat is booked for the whole flight, with ${airline.TURNAROUND_MINUTES} minutes of turnaround.`,
      airline.FLIGHTS[0].durationMinutes
    ),
  theater: () =>
    longShowGuide(
      "theater",
      "Theater seats",
      `${theater.NAME}: seats in three sections, sold per performance.`,
      [
        "The show is the top calendar; each section is a calendar under it; each seat is a calendar under its section, with capacity 1.",
        ...theater.SECTIONS.map((s) => `${s.name}: rows ${s.rows.join(", ")}, seats 1 to ${s.seats.length} (${seats(s.rows, s.seats)} seats).`),
      ],
      `${theater.SHOW_MINUTES}-minute performances on a weekly grid, ${theater.BUFFER_MINUTES} minutes between them.`,
      theater.SHOW_MINUTES
    ),
  cinema: () => ({
    example: "cinema",
    title: "Movie seats",
    what: `${cinema.NAME}: ${cinema.SCREENS.length} screens, each with its own film and showtimes.`,
    organised: [
      "One calendar per screen, open only during its showings, with a floor plan. Every seat on it is booked by itself.",
      `Every screen: rows ${cinema.SEAT_ROWS.join(", ")}, seats 1 to ${cinema.SEAT_NUMBERS.length} (${seats(cinema.SEAT_ROWS, cinema.SEAT_NUMBERS)} seats).`,
    ],
    settings: `${cinema.RUNTIME}-minute showings, ${cinema.BUFFER_MINUTES} minutes to clean between them.`,
    mcp_can_build: "partly",
    steps: screenSteps(cinema.SCREENS),
    cannot_yet: "The screens are calendars side by side, with no page for the whole cinema.",
  }),
  live: () => ({
    example: "live",
    title: "Seats that update live",
    what: `One screen of ${live.REUSED_VENUE}, shown twice: a held seat appears on the other view at once.`,
    organised: [`The same shape as the cinema: one calendar with rows ${live.SEAT_ROWS.join(", ")} and seats 1 to ${live.SEAT_NUMBERS.length} on its floor plan.`],
    settings: "On the example, holds and bookings show up for everyone looking the moment they happen.",
    mcp_can_build: "partly",
    steps: screenSteps(cinema.SCREENS.slice(0, 1)),
    cannot_yet: "The booking page of a created calendar looks again every few seconds instead.",
  }),
};

export function calendarGuide() {
  return {
    what_a_calendar_is:
      "A calendar is one thing that can be booked: a person, a room, a table, a machine, or a group of identical ones. Each calendar has its own opening hours, time zone, slot length and booking link, and one booking takes one place on it.",
    choosing: [
      `Use one calendar with people_or_rooms when several people or rooms belong together and people choose between them, or take anyone who is free: a practice, a salon, a garage's lifts, courts, meeting rooms. Each is booked by itself and can have hours of their own, also outside the calendar's (up to ${MAX_LISTED}).`,
      "Make separate calendars when each should have a booking page, booking rules or meeting requests of its own, or when the lengths of their bookings differ.",
      `Use one calendar with capacity when the places are identical and people only need one of them: a class of 12 is capacity 12, five identical e-bikes are capacity 5 (up to ${MAX_CAPACITY}).`,
      "Use one calendar with a floor_plan when people pick their own table, seat or spot: a restaurant is one calendar, a cinema is one per screen. People book one table or seat, or several together, and all of them share the calendar's hours, slot length and turnover.",
      "A calendar has one level under it: its tables or seats, or its people or rooms. Some examples on delt.at go deeper, or have something with places under a calendar (a studio above its classes). The MCP cannot build that yet; each example below says what it builds instead.",
    ],
    turnover: `buffer_minutes keeps time free after each booking, for cleaning, resetting a table or charging (0 to ${MAX_BUFFER_MINUTES} minutes).`,
    hours_and_time_zones: `weekly_hours are in the calendar's own time zone, an IANA name; use the business's own (the steps below use ${ZONE}). Without weekly_hours a calendar is open Monday to Friday, 09:00 to 17:00. The slot length is ${ALLOWED_SLOT_MINUTES.join(", ")} minutes; the booking link offers slots of that length inside the opening hours.`,
    who_can_book: [
      "takes_meeting_requests false (the default): anyone can book a free slot directly on the booking link; they must be signed in unless the owner turns that off on the dashboard.",
      "takes_meeting_requests true: people ask (request_meeting, or on the booking link) and nothing is booked until the owner approves with approve_meeting_request.",
      'takes_meeting_requests "when_soon": the owner approves only what starts within booking_rules.askWithinHours, and everything later is booked directly.',
      "A booking pass (create_booking_pass) lets one specific agent book directly inside a window, even on a calendar that takes requests.",
    ],
    booking_rules: {
      about: `Set with create_calendar or update_calendar, each calendar its own. Without any: ${rulesInWords({ rules: DEFAULT_RULES, hasPlan: false }).join(" ")} An email is optional and nothing else is asked.`,
      when_to_set: [
        'bookingsPerPerson when that number is wrong for this calendar: lower when regulars would take everything, higher or "none" for a club whose members book every week. It counts accounts, so with a number of your own people have to sign in.',
        "bookingsPerDay and bookingsPerWeek when the person can only do so many, however many hours are open.",
        "noticeMinutes when nobody can turn up unprepared, and ahead for how far people may plan.",
        "cancel when a late cancellation hurts. Whoever books sees it first, and a booking keeps the rule it was made under.",
        `questions for what the person has to know from a guest, up to ${MAX_QUESTIONS}. Ask for as little as possible, and never for a password, a card number or an identity number.`,
      ],
      who_they_bind: "Everybody but the calendar's own owner. A booking pass goes past the approval, the notice and the limits, because handing it out is the owner's yes; its holder still answers the questions.",
      an_email: "A typed address is not checked. Only the address of somebody who signed in is known to be theirs.",
    },
    separation:
      "Every calendar belongs to the signed-in account that created it. Nobody else sees it in list_my_calendars, and nobody else can change it, read its meeting requests or mint passes for it. Other people reach it only through what the owner hands out: the booking link or calendar id (which show free times and let people book or ask, as takes_meeting_requests says) and booking passes. The booking link shows free times only, never other people's bookings.",
    company: {
      pattern:
        "A team on one page: one calendar with people_or_rooms, everybody with their own days, as the step below makes it. Who has no preference gets anyone on it, so rooms booked by themselves go on another calendar. When a person approves each meeting themselves, or needs a booking pass, give them a calendar of their own beside it.",
      steps: [
        create({
          name: "Practice",
          slot_minutes: 30,
          weekly_hours: { monday: MORNING, tuesday: MORNING, wednesday: MORNING, thursday: MORNING, friday: MORNING },
          people_or_rooms: [
            { name: "Anna", weekly_hours: { monday: MORNING, wednesday: MORNING } },
            { name: "Ben", weekly_hours: { tuesday: [{ from: "13:00", to: "18:00" }], saturday: MORNING } },
            { name: "Chris" },
          ],
        }),
      ],
      reaching_each:
        "The booking link shows everybody, and each one also has a link of their own. Separate calendars each have their own booking link, meeting requests and booking passes. A person and a room cannot be booked together in one step yet.",
      requests_or_direct:
        "Give a person's calendar takes_meeting_requests true when that person wants to approve each meeting. Leave it false when anyone with the booking link, or with a booking pass, may book a free time directly, as for a shared room.",
      who_manages:
        "All of them belong to the account that created them; teammates do not manage their own calendar from their own account yet.",
    },
    displays: {
      about: "How a calendar's public booking page looks. Set it with create_calendar's display, or change it with set_calendar_display.",
      available: DISPLAY_NAMES.map((d) => ({ display: d, example: DISPLAYS[d].example, when_to_pick: DISPLAYS[d].pick })),
      not_yet: NOT_YET,
    },
    changing_and_undoing:
      "update_calendar changes a calendar's name, hours, slot length, places, turnover, price, booking rules or whether it takes requests, set_floor_plan its tables or seats, and change_people_or_rooms its people or rooms; bookings already made stay. close_for_once closes a day, some hours, a table or a person without touching either, and open_again undoes it. delete_calendar removes a calendar made by mistake; it is refused while the calendar has future bookings.",
    limits: `One account can own up to ${MAX_CALENDARS_PER_OWNER} calendars; delete_calendar frees a place. One calendar keeps up to ${LIMITS.recordsPerCalendar.toLocaleString("en")} bookings, and all calendars of one account ${LIMITS.recordsPerOwner.toLocaleString("en")}. One account can have ${LIMITS.bookingsPerAccount} bookings ahead on other people's calendars.`,
    examples: (Object.keys(GUIDES) as ExampleId[]).map((id) => GUIDES[id]()),
  };
}
