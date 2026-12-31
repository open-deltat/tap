import type { DeltaT } from "@open-deltat/client";
import { z } from "zod";
import { NOTHING_OPEN, ownsAll, type OpenTime, type Outcome } from "./bookable-service";
import { openingNow } from "./booking-limits";
import { isOpenAt, openingOf } from "./booking-rules";
import { calendarWrites } from "./calendar-writes";
import { inUse, isHeld, whileClosing } from "./closing";
import { checkOwnWeeks } from "./check-week";
import { checkFloorPlan, matchItems, type ReadFloorPlanInput } from "./floor-plan";
import { freeTime } from "./free-time";
import { writeOpenHours } from "./open-hours";
import { dayAt, withOwnHours } from "./own-hours";
import { changeList, isList, itemsOf, type NextListed, type Plan } from "./people-list";
import { isListed, isPlace, placeDay, placeShapes, type PlaceTime } from "./place-times";
import type { BookableRecord, BookableRegistry } from "./public-bookables";
import { slotReadStart, type Slot } from "./slots";

// Turning a drawing, or a list of people or rooms, into things people can book, and back. Each one gets
// a deltat resource under the calendar's own. Nobody's booking may disappear because its table was
// erased, so a table leaves the plan only while nothing is held or booked on it.

const DAY_MS = 86_400_000;

/** Per account, over all its plans. */
export const MAX_ITEMS_PER_OWNER = 1_000;
/** deltat keeps at most 100,000 resources in a tenant, and calendars need some of them. */
export const MAX_ITEMS_ON_SITE = 50_000;

export interface PlaceDeps {
  dt: DeltaT;
  registry: BookableRegistry;
  now?: () => number;
}

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const NOT_YOURS = "You do not own this calendar.";
const NOT_SAVED = "The plan could not be saved just now, and nothing was changed. Try again.";
const READ_FIRST = "This calendar already has a plan. Read it first, then send your change with its revision, so that nothing somebody else drew is lost.";

/**
 * Remove what deltat still has under the calendar that is not on its plan: erased tables, and what a
 * save that failed or died halfway left. None of it can be booked: people reach a table only while it
 * is on the plan, and it leaves the plan only while it is free.
 */
async function tidy(deps: PlaceDeps, calendarId: string): Promise<void> {
  const planned = new Set(deps.registry.get(calendarId)?.floor?.items.map((i) => i.id));
  const there = await deps.dt.resources.get({ parentId: calendarId });
  for (const { id } of there.filter((r) => !planned.has(r.id))) await deps.dt.resources.delete(id);
}

/**
 * Give a calendar this plan, or with null take its plan or its list away. The whole plan is replaced: a
 * table that is left out goes, one of the same name (or id) stays the same table with its bookings.
 *
 * Whoever replaces a plan says which revision they saw: in the plan they send, or in `revision` when
 * they take it away.
 */
export async function setFloorPlan(
  deps: PlaceDeps,
  input: { id: string; owner: string; plan: unknown; revision?: number }
): Promise<Outcome<BookableRecord>> {
  const checked = input.plan === null ? null : checkFloorPlan(input.plan);
  if (checked && !checked.ok) return deps.registry.authorizeOwner(input.id, input.owner) ? checked : fail(NOT_YOURS);
  const plan = checked?.value ?? null;
  return savePlan(deps, input, ({ floor: current }) => {
    if (plan && isList(current)) return fail("This calendar has a list of people or rooms. Take that away first, or draw the plan on a calendar of its own.");
    const seen = plan?.revision ?? input.revision;
    if (current && seen === undefined) return fail(READ_FIRST);
    if (seen !== undefined && seen !== (current?.revision ?? 0)) {
      return fail("Somebody changed this plan in the meantime. Load it again, then make your change.");
    }
    return { ok: true, value: plan };
  });
}

/**
 * Add people or rooms to a calendar's list, change some, or take some off it (people-list.ts). The
 * first one starts the list. A change names only what it is about, so two at once both count.
 */
export async function changePeople(deps: PlaceDeps, input: { id: string; owner: string; change: unknown }): Promise<Outcome<BookableRecord>> {
  return savePlan(deps, input, ({ floor: current, slotMinutes }) => {
    if (current && !isList(current)) return fail("This calendar has a floor plan, so what people book is drawn there.");
    const next = changeList(current?.items ?? [], input.change);
    if (!next.ok) return next;
    const hours = checkOwnWeeks(next.value, slotMinutes);
    return hours.ok ? { ok: true, value: { kind: "list", items: next.value } } : hours;
  });
}

type NextPlan = ReadFloorPlanInput | { readonly kind: "list"; readonly items: readonly NextListed[] };

/** Save what `change` makes of the calendar, which it reads in the calendar's queue. */
async function savePlan(
  deps: PlaceDeps,
  { id, owner }: { id: string; owner: string },
  change: (record: BookableRecord) => Outcome<NextPlan | null>
): Promise<Outcome<BookableRecord>> {
  const now = deps.now ?? Date.now;
  if (!deps.registry.authorizeOwner(id, owner)) return fail(NOT_YOURS);

  return calendarWrites(id, async (): Promise<Outcome<BookableRecord>> => {
    const record = deps.registry.authorizeOwner(id, owner);
    if (!record) return fail(NOT_YOURS);
    const current = record.floor;
    const next = change(record);
    if (!next.ok) return next;
    const plan = next.value;
    if (!plan && !current) return { ok: true, value: record };
    const isDrawn = plan !== null && !("kind" in plan);
    const things = isDrawn ? "tables or seats" : "people or rooms";
    const adds = (plan?.items.length ?? 0) - (current?.items.length ?? 0);
    const refusal = () => {
      const mode = deps.registry.get(id)?.bookingMode;
      if (plan && (mode === "request" || mode === "soon")) {
        return fail(`People book ${things} directly, so a calendar that takes meeting requests cannot have any. Turn requests off first.`);
      }
      const { owned, all } = deps.registry.floorItems(owner);
      if (adds > 0 && owned + adds > MAX_ITEMS_PER_OWNER) return fail(`One account can have ${MAX_ITEMS_PER_OWNER} ${things} in all.`);
      return adds > 0 && all + adds > MAX_ITEMS_ON_SITE ? fail(`No more ${things} can be added on this site right now.`) : null;
    };
    const refusedAtOnce = refusal();
    if (refusedAtOnce) return refusedAtOnce;
    const resource = await deps.dt.resources.find(id);
    if (!resource) return fail(NOT_SAVED);
    const isFirst = plan !== null && !current;
    if (isFirst && !isDrawn && resource.capacity !== 1) {
      return fail(`This calendar takes several bookings at the same time. Set its capacity to 1 first: each of its ${things} is booked by itself.`);
    }

    const there = current ? itemsOf(current) : [];
    const matched = matchItems(there, plan?.items ?? []);
    if (!matched.ok) return matched;
    const kept = new Set(matched.value.flatMap((m) => (m ? [m.id] : [])));
    const leaving = there.filter((i) => !kept.has(i.id));
    // A first plan or list ends booking the calendar itself. Under a drawn plan the bookings it already
    // has can stay: nothing drawn is offered at their times (placeTimes reads the calendar's own free
    // time). On a list each has times of its own, so there it has to be free of bookings too.
    const mustBeFree = [...leaving.map((i) => i.id), ...(isFirst && !isDrawn ? [id] : [])];
    return whileClosing([...mustBeFree, ...(isFirst && isDrawn ? [id] : [])], async (): Promise<Outcome<BookableRecord>> => {
      const busy = await inUse(deps.dt, mustBeFree, now());
      if (busy?.why === "held" || (isFirst && (await isHeld(deps.dt, id, now())))) {
        return fail(`Someone is booking ${leaving.find((i) => i.id === busy?.id)?.name ?? record.name} right now. Try again in a few minutes.`);
      }
      if (busy) {
        const name = leaving.find((i) => i.id === busy.id)?.name ?? record.name;
        return fail(`${name} has bookings that are still to come, so nothing was changed: nobody's booking should disappear without a word. Cancel them first, or keep it.`);
      }
      // With a plan the calendar itself takes one booking at a time: that is what makes an earlier
      // booking on it close its time for everything drawn.
      const placesBefore = current && !isList(current) ? current.placesBefore : isFirst && resource.capacity > 1 ? resource.capacity : undefined;
      const places = plan ? 1 : (placesBefore ?? resource.capacity);
      const changesPlaces = places !== resource.capacity;

      const fresh = (plan?.items ?? []).flatMap(({ name }, i) => (matched.value[i] ? [] : [{ name, at: i }]));
      const made = await deps.dt.resources.createMany(fresh.map(({ name }) => ({ parentId: id, name, capacity: 1, bufferAfter: resource.bufferAfter })));
      const newIds = new Map(fresh.map(({ at }, i) => [at, made[i]?.id]));
      const idAt = (i: number) => matched.value[i]?.id ?? newIds.get(i) ?? "";
      const saving = { turnoverMinutes: Math.round((resource.bufferAfter ?? 0) / 60_000), revision: deps.registry.nextFloorRevision(id) };
      const withIds = (): Plan | null => {
        if (!plan) return null;
        if ("kind" in plan) return { kind: "list", items: plan.items.map((item, i) => ({ ...item, id: idAt(i) })), ...saving };
        const { width, height, marks } = plan;
        return { width, height, marks, items: plan.items.map((item, i) => ({ ...item, id: idAt(i) })), ...(placesBefore !== undefined && { placesBefore }), ...saving };
      };
      const floor = withIds();
      // Before the record, as every change of hours: should this stop halfway, people are offered less
      // than there is, never more, and the next save or the daily roll puts it right.
      const hadOwn = withOwnHours(current);
      if (!record.notOpenYet && (hadOwn || withOwnHours(floor))) {
        const written = await writeOpenHours(deps.dt, { ...record, floor }, now(), hadOwn);
        if (!written.ok) {
          await tidy(deps, id);
          return written;
        }
      }
      // Before the record as well, while nobody can hold any of it.
      if (changesPlaces) await deps.dt.resources.update(id, { capacity: places });
      // Asked again with nothing in between: while these were made, another of the owner's plans may
      // have been saved, or requests turned on.
      const refused = refusal();
      const saved = refused ? undefined : deps.registry.updateOwned(id, owner, { floor });
      if (!saved) {
        if (changesPlaces) await deps.dt.resources.update(id, { capacity: resource.capacity });
        await tidy(deps, id);
        return refused ?? fail(NOT_YOURS);
      }

      const renamed = (floor?.items ?? []).filter((item, i) => matched.value[i] && matched.value[i].name !== item.name);
      // The plan is saved and right by now. What is left in deltat is a name or an unused resource, and
      // the next save tidies again.
      await Promise.all([tidy(deps, id), ...renamed.map((i) => deps.dt.resources.update(i.id, { name: i.name }))]).catch((err: unknown) => {
        console.error(`floor plan of ${id} saved, but deltat was not tidied:`, err instanceof Error ? err.message : "unknown error");
      });
      return { ok: true, value: saved };
    });
  }).catch((err: unknown): Outcome<BookableRecord> => {
    console.error(`floor plan of ${id} could not be saved:`, err instanceof Error ? err.message : "unknown error");
    return fail(NOT_SAVED);
  });
}

/**
 * What `account` (null for someone signed out) can book at a place on one day, YYYY-MM-DD by the clock
 * there. Public, as a calendar's free times are. The owner sees what is free whatever the rules say.
 */
export async function readPlaceDay(deps: PlaceDeps, id: string, day: string, account: string | null): Promise<PlaceTime[]> {
  const place = deps.registry.get(id);
  const now = (deps.now ?? Date.now)();
  if (!isPlace(place) || place.notOpenYet || !z.iso.date().safeParse(day).success) return [];
  const isOwner = ownsAll(deps.registry, [id], account);
  const { until } = openingOf(place, isOwner, now);
  // Before a day nobody can book is worked out: anyone may ask for the year 9999.
  if (Date.parse(day) > until + DAY_MS || Date.parse(day) < now - 2 * DAY_MS) return [];
  const opening = await openingNow(deps.dt, place, isOwner, now, dayAt(place, place.id, day) ?? undefined);
  return placeDay(deps.dt, place, day, now, isOpenAt(opening, place.timezone));
}

/** openTime (bookable-service.ts) for everybody on a list at once. */
export interface ListOpenTime extends Omit<OpenTime, "spans"> {
  /** The free time of each one, by id. */
  readonly free: Readonly<Record<string, readonly Slot[]>>;
}
export const NOBODY_FREE: ListOpenTime = { turnoverMinutes: 0, opening: NOTHING_OPEN.opening, free: {} };

/** From now as far ahead as `account` can book on a calendar with a list of people or rooms. */
export async function readListTimes(deps: PlaceDeps, id: string, account: string | null): Promise<ListOpenTime> {
  const place = deps.registry.get(id);
  if (!isListed(place) || place.notOpenYet) return NOBODY_FREE;
  const now = (deps.now ?? Date.now)();
  const isOwner = ownsAll(deps.registry, [id], account);
  const start = slotReadStart(now);
  const opening = await openingNow(deps.dt, place, isOwner, now, { start, end: openingOf(place, isOwner, now).until });
  const { turnoverMinutes } = place.floor;
  // One slot more, for the last time that begins before the end.
  const end = opening.until + place.slotMinutes * 60_000;
  if (end <= start) return { ...NOBODY_FREE, opening };
  const ids = place.floor.items.map((i) => i.id);
  const free = await freeTime(deps.dt, placeShapes(place, ids), { start, end }, now);
  return { turnoverMinutes, opening, free: Object.fromEntries(ids.map((one) => [one, free[one] ?? []])) };
}
