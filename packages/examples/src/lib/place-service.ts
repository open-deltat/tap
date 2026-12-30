import type { DeltaT } from "@open-deltat/client";
import { MAX_QUERY_WINDOW_MS, type Outcome } from "./bookable-service";
import { calendarWrites } from "./calendar-writes";
import { checkFloorPlan, matchItems, type FloorItem, type FloorPlan } from "./floor-plan";
import { isPlace, placeDay, type PlaceTime } from "./place-times";
import type { BookableRecord, BookableRegistry } from "./public-bookables";

// Turning a drawing into things people can book, and back. Each table or seat gets a deltat resource
// under the calendar's own. Nobody's booking may disappear because its table was erased, so a table
// leaves the plan only while nothing is held or booked on it.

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

/** Held first, then booked: a hold that becomes a booking in between is still seen. */
async function inUse(dt: DeltaT, ids: readonly string[], now: number): Promise<{ id: string; why: "held" | "booked" } | null> {
  const holds = await dt.holds.getMany([...ids]);
  const bookings = await dt.bookings.getMany([...ids]);
  const booked = ids.find((id) => (bookings[id] ?? []).some((b) => b.end > now));
  if (booked) return { id: booked, why: "booked" };
  const held = ids.find((id) => (holds[id] ?? []).some((h) => h.expiresAt > now));
  return held ? { id: held, why: "held" } : null;
}

/** Remove what deltat still has under the calendar that is not on its plan: erased tables, and what a failed save left. */
async function tidy(deps: PlaceDeps, calendarId: string): Promise<void> {
  const planned = new Set(deps.registry.get(calendarId)?.floor?.items.map((i) => i.id));
  const there = await deps.dt.resources.get({ parentId: calendarId });
  for (const { id } of there.filter((r) => !planned.has(r.id))) await deps.dt.resources.delete(id);
}

/**
 * Give a calendar this plan, or with null take its plan away. The whole plan is replaced: a table
 * that is left out goes, one of the same name (or id) stays the same table with its bookings.
 */
export async function setFloorPlan(deps: PlaceDeps, input: { id: string; owner: string; plan: unknown }): Promise<Outcome<BookableRecord>> {
  const { id, owner } = input;
  const now = deps.now ?? Date.now;
  if (!deps.registry.authorizeOwner(id, owner)) return fail(NOT_YOURS);
  const checked = input.plan === null ? null : checkFloorPlan(input.plan);
  if (checked && !checked.ok) return checked;
  const plan = checked?.value ?? null;

  return calendarWrites(id, async (): Promise<Outcome<BookableRecord>> => {
    const record = deps.registry.authorizeOwner(id, owner);
    if (!record) return fail(NOT_YOURS);
    const current = record.floor;
    if (!plan && !current) return { ok: true, value: record };
    if (plan?.revision !== undefined && plan.revision !== (current?.revision ?? 0)) {
      return fail("Somebody changed this plan in the meantime. Load it again, then make your change.");
    }
    if (plan && record.bookingMode === "request") {
      return fail("People book tables and seats directly, so a calendar that takes meeting requests cannot have a plan. Turn requests off first.");
    }
    const resource = await deps.dt.resources.find(id);
    if (!resource) return fail(NOT_SAVED);
    if (plan && !current && resource.capacity !== 1) {
      return fail("This calendar takes several bookings at the same time. Set its capacity to 1 first: on a plan, every table or seat is booked by itself.");
    }

    const matched = matchItems(current?.items ?? [], plan?.items ?? []);
    if (!matched.ok) return matched;
    const kept = new Set(matched.value.flatMap((m) => (m ? [m.id] : [])));
    const leaving = (current?.items ?? []).filter((i) => !kept.has(i.id));
    // A calendar's first plan ends booking the calendar itself, so that has to be free of bookings too.
    const mustBeFree = [...leaving.map((i) => i.id), ...(plan && !current ? [id] : [])];
    const refusal = async (): Promise<{ ok: false; error: string } | null> => {
      const busy = mustBeFree.length ? await inUse(deps.dt, mustBeFree, now()) : null;
      if (!busy) return null;
      const name = leaving.find((i) => i.id === busy.id)?.name ?? record.name;
      return busy.why === "held"
        ? fail(`Someone is booking ${name} right now. Try again in a few minutes.`)
        : fail(`${name} has bookings that are still to come, so nothing was changed: nobody's booking should disappear without a word. Cancel them first, or keep it.`);
    };
    const before = await refusal();
    if (before) return before;

    const adds = (plan?.items.length ?? 0) - (current?.items.length ?? 0);
    const tooMany = () => {
      const { owned, all } = deps.registry.floorItems(owner);
      if (owned + adds > MAX_ITEMS_PER_OWNER) return fail(`One account can have ${MAX_ITEMS_PER_OWNER} tables and seats in all.`);
      return adds > 0 && all + adds > MAX_ITEMS_ON_SITE ? fail("No more tables or seats can be added on this site right now.") : null;
    };
    const full = tooMany();
    if (full) return full;

    const isNew = (plan?.items ?? []).filter((_, i) => !matched.value[i]);
    const made = await deps.dt.resources.createMany(
      isNew.map((i) => ({ parentId: id, name: i.name, capacity: 1, bufferAfter: resource.bufferAfter }))
    );
    const newIds = made.map((m) => m.id);
    const floor: FloorPlan | null = plan && {
      width: plan.width,
      height: plan.height,
      marks: plan.marks,
      items: plan.items.map((item, i): FloorItem => ({ ...item, id: matched.value[i]?.id ?? newIds[isNew.indexOf(item)] ?? "" })),
      turnoverMinutes: Math.round((resource.bufferAfter ?? 0) / 60_000),
      revision: (current?.revision ?? 0) + 1,
    };
    // Asked again, because another of the owner's plans may have been saved while these were made.
    const refused = tooMany();
    const saved = refused ? undefined : deps.registry.updateOwned(id, owner, { floor });
    if (!saved) {
      await tidy(deps, id);
      return refused ?? fail(NOT_YOURS);
    }
    // From here nobody can hold what left the plan. Someone may have just before, so look once more.
    const after = await refusal().catch(() => fail(NOT_SAVED));
    if (after) {
      deps.registry.updateOwned(id, owner, { floor: current });
      await tidy(deps, id);
      return after;
    }

    const renamed = (floor?.items ?? []).filter((item, i) => matched.value[i] && matched.value[i].name !== item.name);
    // The plan is saved and right by now. What is left in deltat is a name or an unused resource, and
    // the next save tidies again.
    await Promise.all([tidy(deps, id), ...renamed.map((i) => deps.dt.resources.update(i.id, { name: i.name }))]).catch((err: unknown) => {
      console.error(`floor plan of ${id} saved, but deltat was not tidied:`, err instanceof Error ? err.message : "unknown error");
    });
    return { ok: true, value: saved };
  }).catch((err: unknown): Outcome<BookableRecord> => {
    console.error(`floor plan of ${id} could not be saved:`, err instanceof Error ? err.message : "unknown error");
    return fail(NOT_SAVED);
  });
}

/** What is free at a place on one day (YYYY-MM-DD, by the clock there). Public, as a calendar's free times are. */
export async function readPlaceDay(deps: PlaceDeps, id: string, day: string): Promise<PlaceTime[]> {
  const place = deps.registry.get(id);
  const now = (deps.now ?? Date.now)();
  const at = Date.parse(day);
  if (!isPlace(place) || Number.isNaN(at) || Math.abs(at - now) > MAX_QUERY_WINDOW_MS) return [];
  return placeDay(deps.dt, place, day, now);
}
