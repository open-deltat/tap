import type { CreateCalendarArgs } from "@open-deltat/examples/lib/calendars-mcp";
import type { ListChange, ListedItem } from "@open-deltat/examples/lib/people-list";
import { fromWeek, toWeek } from "@open-deltat/examples/lib/weekly-hours";
import type { WeekHours } from "@open-deltat/examples/builder/schedule";

// The people or rooms on a calendar as they are typed, on /new and on the calendar's own page. Whether
// something will do is for the service to say, as with the rest of a calendar.

export interface PersonDraft {
  /** The id once it is on a calendar, and one of the form's own before that. */
  readonly key: string;
  readonly name: string;
  /** Their own hours, or null for the calendar's. */
  readonly week: WeekHours | null;
  /** Empty for the calendar's price. */
  readonly price: string;
  /** How many people it is for. */
  readonly people: string;
}

type Args = NonNullable<CreateCalendarArgs["people_or_rooms"]>;

export const newPerson = (): PersonDraft => ({ key: crypto.randomUUID(), name: "", week: null, price: "", people: "1" });

/** A line added and then left alone. With hours or a price but no name it is somebody whose name is missing. */
export const isUntouched = ({ name, week, price, people }: PersonDraft): boolean => name.trim() === "" && week === null && price.trim() === "" && people.trim() === "1";

const amountOf =(price: string): number | null => (price.trim() === "" ? null : Number(price.replace(",", ".")));
const centsOf = (price: string): number | null => {
  const amount = amountOf(price);
  return amount === null ? null : Math.round(amount * 100);
};

export const fromArgs = (args: Args): PersonDraft[] =>
  args.map(({ name, weekly_hours, price, people }) => ({
    key: name,
    name,
    week: weekly_hours ? toWeek(weekly_hours) : null,
    price: price === undefined || price === null ? "" : String(price),
    people: String(people ?? 1),
  }));

export const toArgs = (people: readonly PersonDraft[]): Args =>
  people.map((p) => ({
    name: p.name,
    weekly_hours: p.week ? fromWeek(p.week) : undefined,
    price: amountOf(p.price) ?? undefined,
    people: p.people.trim() === "1" ? undefined : Number(p.people),
  }));

export const fromItems = (items: readonly ListedItem[]): PersonDraft[] =>
  items.map((i) => ({ key: i.id, name: i.name, week: i.week, price: i.priceCents === null ? "" : String(i.priceCents / 100), people: String(i.people) }));

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Only what was changed since `saved`, so that what somebody else changed meanwhile stays. */
export function changeOf(saved: readonly PersonDraft[], now: readonly PersonDraft[]): ListChange {
  const before = new Map(saved.map((p) => [p.key, p]));
  const kept = new Set(now.map((p) => p.key));
  return {
    remove: saved.filter((p) => !kept.has(p.key)).map((p) => p.key),
    change: now.flatMap((p) => {
      const was = before.get(p.key);
      if (!was || same(was, p)) return [];
      return {
        who: p.key,
        ...(p.name !== was.name && { name: p.name }),
        ...(!same(p.week, was.week) && { week: p.week }),
        ...(p.price !== was.price && { priceCents: centsOf(p.price) }),
        ...(p.people !== was.people && { people: Number(p.people) }),
      };
    }),
    add: now.filter((p) => !before.has(p.key)).map(({ name, week, price, people }) => ({ name, week, priceCents: centsOf(price), people: Number(people) })),
  };
}
