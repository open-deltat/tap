import { sqlstateOf } from "@open-deltat/client";
import { encodeTime } from "ulid";
import { dt } from "../../lib/deltat";
import { addLocalDays, baseMs, ensureSchedule, findRootByName } from "../../actions/seed-helpers";
import { SECTIONS } from "./bowl";
import { crowdIn } from "./crowd";
import type { Show, Stand } from "./read";
import { seatLabel, seatRuns } from "./seat-names";
import { EVENT_DAYS, NAME, sectionName, TIERS } from "./structure";

// The tiers and sections are in ./structure, which the hosted MCP's modelling guide reads too; this
// file only builds them and sells the seats of ./crowd.

export async function seedStadium(): Promise<string[]> {
  const existing = await findRootByName(NAME);
  if (existing) {
    await ensureSchedule(existing, EVENT_DAYS);
    return [existing];
  }

  const stadium = await dt.resources.create({ name: NAME });

  // From yesterday on: west of here it still is, and a visitor there opens the page on that day's shows.
  await ensureSchedule(stadium.id, EVENT_DAYS, { from: addLocalDays(baseMs(), -1) });

  for (const [ring, { name, sections, capacity }] of TIERS.entries()) {
    const tier = await dt.resources.create({ parentId: stadium.id, name });
    await dt.resources.createMany(Array.from({ length: sections }, (_, idx) => ({ parentId: tier.id, name: sectionName(ring, idx), capacity })));
  }

  return [stadium.id];
}

/** As many bookings as Δt takes in one statement. */
const BATCH = 1_000;

/**
 * Sells the seats of a show's crowd. Neighbours in a row are one booking: one per seat would be 70,000
 * of them, and every open page reads them all again after each change. So Δt counts a group as one of
 * the stand's places, and how many seats are left is counted from the labels.
 */
export async function fillShow(stands: readonly (Stand | null)[], { start, end }: Show): Promise<void> {
  const bookings = SECTIONS.flatMap((section, i) => {
    const stand = stands[i];
    if (!stand) return [];
    return seatRuns(section, crowdIn(section, start)).map(({ cell, text }) => ({
      // Always the same for the same seats, so two first visitors at once don't sell them twice.
      id: `${encodeTime(start)}${String(section.index).padStart(8, "0")}${String(cell).padStart(8, "0")}`,
      resourceId: stand.id,
      start,
      end,
      label: seatLabel(section, stand.name, text),
    }));
  });
  for (let i = 0; i < bookings.length; i += BATCH) {
    await dt.bookings.create(bookings.slice(i, i + BATCH)).catch((err: unknown) => {
      if (sqlstateOf(err) !== "23505") throw err;
    });
  }
}
