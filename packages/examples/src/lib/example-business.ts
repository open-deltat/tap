import { busyDay, restaurantDemand } from "@open-deltat/shared/busy-hours";
import * as restaurant from "../examples/restaurant/structure";
import type { Answer } from "./booking-questions";
import type { CreateCalendarArgs } from "./calendars-mcp";
import type { Listing, ListingKind } from "./listings";
import { startingPoints } from "./starting-points";

// The made-up businesses somebody opens from their dashboard to see what a calendar here can do: each
// feature stands where it lives, in a restaurant with guests, an evening closed for a party and people
// who wait for an answer, and in a practice whose doctors each have days of their own. A new feature gets its example here, as a line on the calendar that shows it:
// what create_calendar takes belongs in `args`, what happens on it afterwards in the lists below. If
// it is not seen by opening that calendar, it also gets a line on the dashboard (example-group.tsx).
//
// Nobody in here is real. A guest is a first name and a letter, and never has an address.

/** Days count from the day it is opened, times by the clock at the place. */
export interface When {
  readonly inDays: number;
  readonly at: string;
}

export interface ExampleBooking extends When {
  /** Null is the person who opened the example, so that Your bookings has one as well. */
  readonly guest: string | null;
  /**
   * Tables, seats, people or rooms by name, booked in one go. Left out where people book the calendar
   * itself. Whoever isn't there then, because it is their day off, has no such booking.
   */
  readonly tables?: readonly string[];
  /** To what the calendar's booking rules ask. */
  readonly answers?: readonly Answer[];
}

export interface ExampleRequest extends When {
  readonly guest: string;
  readonly note: string;
  /** Answered already, so it is a booking. */
  readonly approved?: true;
}

/** Moved on together to the first day on which it would have been open: nobody is away on their day off. */
export interface ExampleClosing {
  readonly fromDay: number;
  readonly toDay: number;
  readonly hours: { readonly from: string; readonly to: string } | null;
  /** By name; null closes everything. */
  readonly tables: readonly string[] | null;
}

export interface ExampleCalendar {
  readonly args: Omit<CreateCalendarArgs, "timezone">;
  readonly bookings: readonly ExampleBooking[];
  readonly requests: readonly ExampleRequest[];
  readonly closed: readonly ExampleClosing[];
  /** What search would show it as. It is never in there: only its owner is shown the result. */
  readonly kind: ListingKind;
}

/** The example goes by itself after these, and it has guests on each of them. */
export const EXAMPLE_DAYS = 7;

const GUESTS = [
  ...["Mara L.", "Jonas W.", "Priya S.", "Tom B.", "Elif K.", "Noah F.", "Greta M.", "Luis O.", "Ada R.", "Finn H."],
  ...["Yuki T.", "Clara V.", "Omar D.", "Ines P.", "Paul G.", "Leni Z.", "Sami N.", "Ruth E.", "Milo C.", "Zoe A."],
] as const;
const guest = (n: number): string => GUESTS[n % GUESTS.length] ?? GUESTS[0];

/** Who sits together at the restaurant. The two tables in one are one large party. */
const PARTIES = ["P1", "P2", "P3", "P4", "D1", "D2", "D3", "D4", "D5 D6", "VIP1", "VIP2", "B1 B2", "B3 B4 B5", "B6 B7", "B8", "B9 B10"] as const;

/** How much of what a day will have is booked already, by how many days ahead it is. */
const BOOKED_AHEAD = [1, 1, 0.9, 0.6, 0.45, 0.35, 0.25] as const;

/** The evening the place is closed for once, for the party in the private room, and who had booked before that. */
const PARTY = { inDays: 1, from: "17:00", stillComes: "D3" } as const;

/** The table that is broken, until it is mended. */
const BROKEN = { fromDay: 0, toDay: 2, hours: null, tables: [restaurant.BLOCKED_TABLE] } as const;

/** Where the person who opened the example sits. */
const YOURS = { inDays: 2, at: "19:00", table: "P1" } as const;

/** Times at the restaurant the dashboard points to: two tables booked as one, and the evening nobody new can come. */
export const LARGE_PARTY: When & { readonly table: string } = { inDays: 0, at: "19:00", table: "D5" };
export const CLOSED_EVENING: When = { inDays: PARTY.inDays, at: "19:00" };

/** Full at seven, as a restaurant is, quiet in the afternoon, and emptier the further ahead the day is. */
const dinners: readonly ExampleBooking[] = BOOKED_AHEAD.flatMap((share, inDays) =>
  busyDay(PARTIES, {
    key: `day ${inDays}`,
    opens: 11,
    closes: 22,
    every: 120,
    takes: restaurant.SEATING_MINUTES + restaurant.TURNOVER_MINUTES,
    demand: (hour, weekday) => restaurantDemand(hour, weekday) * share,
  }).flatMap(({ place: party, hour }, i): ExampleBooking[] => {
    const at = `${hour}:00`;
    const tables = party.split(" ");
    const isShut = (tables.includes(restaurant.BLOCKED_TABLE) && inDays <= BROKEN.toDay) || (inDays === PARTY.inDays && at >= PARTY.from);
    const stillComes = inDays === PARTY.inDays && at === CLOSED_EVENING.at && tables.includes(PARTY.stillComes);
    const isYours = inDays === YOURS.inDays && at === YOURS.at && tables.includes(YOURS.table);
    return isShut && !stillComes ? [] : [{ inDays, at, tables, guest: isYours ? null : guest(inDays * 3 + i) }];
  })
);

/** How many come to the class on each day; the second one is full. */
const CLASS_PLACES = 8;
const CLASS_QUESTION = "Is there anything you cannot eat?";
const cannotEat = (n: number) => ["Nuts", "I'm vegan", "Gluten"][n % 3] ?? "Nuts";
const inClass: readonly ExampleBooking[] = [5, CLASS_PLACES, 3, 6, 2, 4, 1].flatMap((people, inDays) =>
  Array.from({ length: people }, (_, i) => ({
    ...{ inDays, at: "17:00", guest: guest(inDays * 7 + i) },
    answers: i % 3 === 0 ? [{ question: CLASS_QUESTION, answer: cannotEat(inDays + i / 3) }] : [],
  }))
);

const [MORNING, AFTERNOON] = [{ from: "08:00", to: "12:00" }, { from: "14:00", to: "18:00" }];

/** The doctor who can't come in, on their first day at work after today. Whoever had booked before is still on it. */
export const AWAY = { name: "Dr. Maple", fromDay: 1 } as const;

const PRACTICE = {
  name: "Old Town Practice",
  slot_minutes: 30,
  weekly_hours: { monday: [MORNING, AFTERNOON], tuesday: [MORNING, AFTERNOON], wednesday: [MORNING, AFTERNOON], thursday: [MORNING, AFTERNOON], friday: [MORNING] },
  people_or_rooms: [
    { name: AWAY.name, weekly_hours: { monday: [MORNING, AFTERNOON], tuesday: [MORNING], thursday: [MORNING, AFTERNOON], friday: [MORNING] } },
    // Also on a Saturday, when the practice itself is closed.
    { name: "Dr. Birch", weekly_hours: { tuesday: [AFTERNOON], wednesday: [MORNING, AFTERNOON], thursday: [AFTERNOON], saturday: [{ from: "09:00", to: "13:00" }] } },
    { name: "Dr. Cedar", weekly_hours: { monday: [MORNING], wednesday: [MORNING], friday: [MORNING] } },
  ],
} satisfies Omit<CreateCalendarArgs, "timezone">;

/** Beside the doctors and not among them: whoever takes any doctor doesn't want to be given the room. */
const ROOM = { name: "Treatment room", slot_minutes: 60, weekly_hours: PRACTICE.weekly_hours } satisfies Omit<CreateCalendarArgs, "timezone">;

/** When somebody comes on each day, as at the restaurant: more today than at the end of the week. */
const appointmentsAt = (times: readonly string[], who: number, tables?: readonly string[]): readonly ExampleBooking[] =>
  Array.from({ length: EXAMPLE_DAYS }, (_, inDays) =>
    times.flatMap((at, i): ExampleBooking[] => ((i * 3 + who * 2 + inDays) % 8 >= 2 + inDays / 2 ? [{ inDays, at, tables, guest: guest(inDays * 5 + who * 7 + i) }] : []))
  ).flat();
const appointments = PRACTICE.people_or_rooms.flatMap(({ name }, who) =>
  appointmentsAt(["08:00", "09:00", "09:30", "10:30", "11:00", "14:00", "15:30", "16:00", "17:00"], who, [name])
);

const everyDay = (from: string, to: string) => {
  const day = [{ from, to }];
  return { monday: day, tuesday: day, wednesday: day, thursday: day, friday: day, saturday: day, sunday: day };
};

const place = startingPoints().find((p) => p.id === "restaurant");
if (!place) throw new Error("There is no restaurant to start from.");

/** Drawn on the card that opens it. */
export const EXAMPLE_PLAN = place.plan;

/** The first one is where the person lands. */
export const EXAMPLE_CALENDARS: readonly ExampleCalendar[] = [
  {
    args: place.args,
    bookings: dinners,
    requests: [],
    closed: [
      { fromDay: PARTY.inDays, toDay: PARTY.inDays, hours: { from: PARTY.from, to: "22:00" }, tables: null },
      BROKEN,
    ],
    kind: "food/restaurant-table",
  },
  {
    args: { name: "Private dining", slot_minutes: 180, weekly_hours: everyDay("18:00", "21:00"), takes_meeting_requests: true },
    bookings: [],
    requests: [
      { inDays: PARTY.inDays, at: "18:00", guest: "Ada R.", note: "Retirement party for sixty. Can we have the whole restaurant?", approved: true },
      { inDays: 2, at: "18:00", guest: "Jonas W.", note: "Birthday dinner for twelve. Can we bring our own cake?" },
      { inDays: 2, at: "18:00", guest: "Priya S.", note: "Team dinner, eight people, two of them vegetarian." },
      { inDays: 5, at: "18:00", guest: "Luis O.", note: "Small wedding party. Is there room for a piano?" },
    ],
    closed: [],
    kind: "room/event-space",
  },
  {
    args: {
      ...{ name: "Pasta class", slot_minutes: 120, weekly_hours: everyDay("17:00", "19:00"), capacity: CLASS_PLACES, price: { amount: 45, currency: "EUR" } },
      booking_rules: { questions: [{ kind: "short_text", label: CLASS_QUESTION, required: false }], cancel: { kind: "until", hours: 24 } },
    },
    bookings: inClass,
    requests: [],
    closed: [],
    kind: "service/lesson",
  },
  {
    args: PRACTICE,
    bookings: appointments,
    requests: [],
    closed: [{ fromDay: AWAY.fromDay, toDay: AWAY.fromDay, hours: null, tables: [AWAY.name] }],
    kind: "health/doctor",
  },
  { args: ROOM, bookings: appointmentsAt(["08:00", "10:00", "11:00", "14:00", "16:00"], 3), requests: [], closed: [], kind: "room/studio" },
];

/** The calendars of the practice, by name. The others are the restaurant's. */
export const PRACTICE_NAMES: readonly string[] = [PRACTICE.name, ROOM.name];

/** The search result an example calendar would be. Whoever renames it still gets one. */
export const exampleListing = ({ name }: { readonly name: string }): Listing => {
  const { kind } = EXAMPLE_CALENDARS.find((c) => c.args.name === name) ?? { kind: "food/restaurant-table" };
  return { kind, place: "Market Square 4, Old Town", lat: 0, lon: 0 };
};
