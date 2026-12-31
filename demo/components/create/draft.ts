import type { CreateCalendarArgs } from "@open-deltat/examples/lib/calendars-mcp";
import type { StartId, StartingPoint } from "@open-deltat/examples/lib/starting-points";
import { fromWeek, toWeek } from "@open-deltat/examples/lib/weekly-hours";
import type { WeekHours } from "@open-deltat/examples/builder/schedule";
import { fromArgs, toArgs, type PersonDraft } from "@/components/people/people-draft";

// What the create form holds, and the create_calendar call it becomes. Numbers stay as they were
// typed; whether one will do is for the service to say, which checks every calendar the same way.

export interface Settings {
  readonly slotMinutes: number;
  readonly week: WeekHours;
  readonly places: string;
  readonly freeAfter: string;
  readonly price: string;
  readonly currency: string;
  readonly asksFirst: boolean;
  /** The people or rooms on it, or null where it is booked as a whole or has a plan. */
  readonly people: readonly PersonDraft[] | null;
}

/**
 * Only what the person changed: the rest is the example's. The name and the zone are theirs whatever
 * they start from. The settings belong to one example, so looking at another shows that one as it is
 * and coming back loses nothing.
 */
export interface Draft {
  readonly name?: string;
  readonly timezone?: string;
  readonly changed: { readonly [Start in StartId]?: Partial<Settings> };
  /** The id of this one calendar from the first press on: sent twice, it is made once. */
  readonly press?: string;
}

export const EMPTY_DRAFT: Draft = { changed: {} };

const asExample = ({ args }: StartingPoint): Settings => ({
  slotMinutes: args.slot_minutes ?? 30,
  week: toWeek(args.weekly_hours ?? {}),
  places: String(args.capacity ?? 1),
  freeAfter: String(args.buffer_minutes ?? 0),
  price: args.price ? String(args.price.amount) : "",
  currency: args.price?.currency ?? "EUR",
  asksFirst: args.takes_meeting_requests === true,
  people: args.people_or_rooms ? fromArgs(args.people_or_rooms) : null,
});

export const settingsOf = (draft: Draft, point: StartingPoint): Settings => ({ ...asExample(point), ...draft.changed[point.id] });
export const nameOf = (draft: Draft, point: StartingPoint): string => draft.name ?? point.args.name;

export const withSettings = (draft: Draft, { id }: StartingPoint, changed: Partial<Settings>): Draft => ({
  ...draft,
  changed: { ...draft.changed, [id]: { ...draft.changed[id], ...changed } },
});

const amountOf = (price: string): number | null => (price.trim() === "" ? null : Number(price.replace(",", ".")));

/** The price as the preview shows it: null while there is none, or none that can be read. */
export function priceCentsOf({ price }: Settings): number | null {
  const amount = amountOf(price);
  return amount !== null && Number.isFinite(amount) ? Math.round(amount * 100) : null;
}

/** `zone` is the visitor's own, for whoever picked none. */
export function argsOf(draft: Draft, point: StartingPoint, zone: string): CreateCalendarArgs {
  const { slotMinutes, week, places, freeAfter, price, currency, asksFirst, people } = settingsOf(draft, point);
  const amount = amountOf(price);
  return {
    ...point.args,
    name: nameOf(draft, point),
    timezone: draft.timezone ?? zone,
    slot_minutes: slotMinutes,
    weekly_hours: fromWeek(week),
    capacity: Number(places),
    buffer_minutes: Number(freeAfter),
    price: amount === null ? undefined : { amount, currency },
    takes_meeting_requests: asksFirst,
    people_or_rooms: people ? toArgs(people) : undefined,
  };
}

/** The visitor's zone where a calendar can be in it. A browser can know a place by an older name than the list has. */
export function zoneFor(own: string | null, zones: readonly string[]): string {
  const [area, place] = own?.split("/") ?? [];
  return own && place && zones.some((zone) => zone.startsWith(`${area}/`)) ? own : "UTC";
}
