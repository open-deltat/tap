import { z } from "zod";
import { MAX_LISTED, type ListChange, type PeopleList } from "./people-list";
import { fromWeek, toWeek, type NamedWeek } from "./weekly-hours";

// A list of people or rooms in the words an assistant writes and reads: prices in whole currency and
// weeks by the names of the days. What it sends becomes a ListChange, which is checked there.

const Name = z.string().max(80);
const People = z.number().optional().describe("How many people it is for, e.g. 8 for a meeting room. Defaults to 1");
const PriceOf = z.number().nullable().optional().describe("For one booking, e.g. 45 or 12.5. Leave out for the calendar's own price; 0 is free");
const hoursOf = <T extends z.ZodType<NamedWeek>>(week: T) =>
  week.nullable().optional().describe("Their own hours, also outside the calendar's: they replace the calendar's hours for this one. Leave out, or null, for the calendar's");

/** `week` is the WeeklyHours of create_calendar, so that a week is written one way. */
export const peopleArgs = <T extends z.ZodType<NamedWeek>>(week: T) => {
  const One = z.strictObject({ name: Name.describe('What people pick, unique on the calendar, e.g. "Anna", "Lift 2" or "Room A"'), weekly_hours: hoursOf(week), price: PriceOf, people: People });
  return {
    onCreate: z
      .array(One)
      .min(1)
      .max(MAX_LISTED)
      .describe(
        `When several people or rooms can each be booked on one page: a practice's doctors, a salon's stylists, a garage's lifts, courts, meeting rooms. Each is booked by itself, with hours of their own or the calendar's. People pick one, or anyone who is free. Not together with floor_plan, and at most ${MAX_LISTED}`
      ),
    onChange: {
      add: z.array(One).max(MAX_LISTED).optional().describe("New ones"),
      change: z
        .array(z.strictObject({ who: Name.describe("The name as it is now"), new_name: Name.optional(), weekly_hours: hoursOf(week), price: PriceOf, people: People }))
        .max(MAX_LISTED)
        .optional()
        .describe("Only what changes about each; the rest stays"),
      remove: z.array(Name).max(MAX_LISTED).optional().describe("Names of those to take off. Refused while they have bookings to come"),
    },
  };
};

interface Listed {
  readonly weekly_hours?: NamedWeek | null;
  readonly price?: number | null;
  readonly people?: number;
}

/** What was left out stays left out: in a change that means it stays as it is. */
const fields = ({ weekly_hours, price, people }: Listed) => ({
  ...(weekly_hours !== undefined && { week: weekly_hours && toWeek(weekly_hours) }),
  ...(price !== undefined && { priceCents: price === null ? null : Math.round(price * 100) }),
  ...(people !== undefined && { people }),
});

export const toAdded = (added: readonly (Listed & { readonly name: string })[]): NonNullable<ListChange["add"]> => added.map(({ name, ...one }) => ({ name, ...fields(one) }));

export const toListChange = ({ add = [], change = [], remove = [] }: {
  readonly add?: readonly (Listed & { readonly name: string })[];
  readonly change?: readonly (Listed & { readonly who: string; readonly new_name?: string })[];
  readonly remove?: readonly string[];
}): ListChange => ({
  add: toAdded(add),
  change: change.map(({ who, new_name, ...one }) => ({ who, ...(new_name !== undefined && { name: new_name }), ...fields(one) })),
  remove: [...remove],
});

/** Those on the list as create_calendar takes them; weekly_hours null means the calendar's. */
export const describePeople = (list: PeopleList) =>
  list.items.map((i) => ({ name: i.name, weekly_hours: i.week && fromWeek(i.week), price: i.priceCents === null ? null : i.priceCents / 100, people: i.people }));
