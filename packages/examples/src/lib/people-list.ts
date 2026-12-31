import { z } from "zod";
import type { Outcome } from "./bookable-service";
import { MAX_ITEM_PEOPLE, sameName, text, whole, type FloorPlan } from "./floor-plan";
import type { WeekHours } from "../examples/builder/schedule";

// People or rooms on one calendar, as a plain list: three doctors, two chairs, four meeting rooms.
// The same as tables on a floor plan, each a deltat resource of its own under the calendar's, but
// without a drawing, and each can have hours of its own. What they are is the owner's business: here
// they are names.

/** Each one's own hours are written out day by day in deltat. */
export const MAX_LISTED = 30;
export const MAX_LISTED_NAME_LENGTH = 40;

const block = z.strictObject({ start: z.string(), end: z.string() });
const blocks = z.array(block).optional();
/** Only its shape. Whether the hours make sense is asked by checkWeek (check-week.ts), which can say what is wrong. */
const Week = z
  .strictObject({ 0: blocks, 1: blocks, 2: blocks, 3: blocks, 4: blocks, 5: blocks, 6: blocks })
  .transform((week): WeekHours => Object.fromEntries(Object.entries(week).flatMap(([dow, open]) => (open ? [[dow, open]] : []))));

const FIELDS = {
  name: text("name", MAX_LISTED_NAME_LENGTH),
  /** How many people it is for: a meeting room for eight. */
  people: whole("People", 1, MAX_ITEM_PEOPLE),
  priceCents: whole("A price in cents", 0, 1_000_000).nullable(),
  /** Its own hours, or null for the calendar's. */
  week: Week.nullable(),
};
/** One to be added, so without an id. */
export const Listed = z.strictObject({ ...FIELDS, people: FIELDS.people.default(1), priceCents: FIELDS.priceCents.default(null), week: FIELDS.week.default(null) });

const StoredPeopleList = z.object({
  kind: z.literal("list"),
  items: z.array(Listed.extend({ id: z.string() })).min(1),
  /** As on a floor plan. */
  turnoverMinutes: z.number().int().min(0),
  revision: z.number().int(),
});
export type PeopleList = Readonly<z.output<typeof StoredPeopleList>>;
/** Somebody or something on the list. `id` is its deltat resource and its booking link. */
export type ListedItem = Readonly<PeopleList["items"][number]>;

/** What people pick from on a calendar. */
export type Plan = FloorPlan | PeopleList;
export const isList = (plan: Plan | null): plan is PeopleList => plan !== null && "kind" in plan;
/** What a drawn table and a person on a list have in common. */
export const itemsOf = (plan: Plan): readonly Pick<ListedItem, "id" | "name" | "people" | "priceCents">[] => plan.items;

export function readPeopleList(stored: unknown): PeopleList | null {
  const parsed = StoredPeopleList.safeParse(stored);
  return parsed.success ? parsed.data : null;
}

/** `who` is an id or a name. What is left out stays as it is. */
export const ListChangeSchema = z.strictObject({
  remove: z.array(z.string()).default([]),
  change: z.array(z.strictObject({ who: z.string(), ...FIELDS }).partial().required({ who: true })).default([]),
  add: z.array(Listed).default([]),
});
export type ListChange = z.input<typeof ListChangeSchema>;

/** Those on a list after a change. One that is new has no id yet. */
export type NextListed = Omit<ListedItem, "id"> & { readonly id?: string };

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

export function changeList(current: readonly ListedItem[], input: unknown): Outcome<readonly NextListed[]> {
  const parsed = ListChangeSchema.safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "That cannot be read.");
  const { remove, change, add } = parsed.data;
  const find = (who: string) => current.find((i) => i.id === who) ?? current.find((i) => sameName(i.name) === sameName(who.trim()));
  const unknown = [...remove, ...change.map((c) => c.who)].find((who) => !find(who));
  if (unknown !== undefined) return fail(`There is no ${unknown} here${current.length > 0 ? `, only ${current.map((i) => i.name).join(", ")}` : ""}.`);

  const gone = new Set(remove.map((who) => find(who)?.id));
  const changes = Map.groupBy(change, ({ who }) => find(who)?.id);
  const kept = current
    .filter((i) => !gone.has(i.id))
    .map((i): NextListed => (changes.get(i.id) ?? []).reduce((item, { who: _who, ...fields }) => ({ ...item, ...fields }), i));
  const next = [...kept, ...add];
  if (next.length === 0) return fail(current.length > 0 ? "One has to stay on the list. Add somebody else first, or take the whole list away." : "Add at least one person or room.");
  if (next.length > MAX_LISTED) return fail(`One calendar has at most ${MAX_LISTED} people or rooms.`);
  const names = next.map((i) => sameName(i.name));
  const twice = next.find((_, i) => names.indexOf(names[i] ?? "") !== i);
  return twice ? fail(`Two are called ${twice.name}. Give each its own name.`) : { ok: true, value: next };
}
