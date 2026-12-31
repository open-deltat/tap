"use server";

import { createVenue, createSeats, ensureSchedule, findRootByName } from "../../actions/seed-helpers";
import { BUFFER_MINUTES, NAME, SECTIONS, SHOWTIMES } from "./structure";

// The sections, seats and showtimes are in ./structure, which the hosted MCP's modelling guide reads
// too; this file only builds them.

export async function seedTheater(): Promise<string[]> {
  const existing = await findRootByName(NAME);
  if (existing) {
    await ensureSchedule(existing, SHOWTIMES);
    return [existing];
  }

  const ham = await createVenue(NAME, BUFFER_MINUTES);

  for (const section of SECTIONS) {
    const sec = await createVenue(section.name, BUFFER_MINUTES, ham.id);
    await createSeats(sec.id, section.rows, section.seats, BUFFER_MINUTES);
  }

  await ensureSchedule(ham.id, SHOWTIMES);

  return [ham.id];
}
