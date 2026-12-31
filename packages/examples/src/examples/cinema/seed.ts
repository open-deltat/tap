"use server";

import { dt } from "../../lib/deltat";
import { createVenue, createSeats, ensureSchedule, prebookSeats, findRootByName, baseMs } from "../../actions/seed-helpers";
import { BUFFER_MINUTES, HOUSE_HOURS, NAME, RUNTIME, SCREENS, SEAT_NUMBERS, SEAT_ROWS, showtimes } from "./structure";

// The screens, seating and showtimes are in ./structure, which the hosted MCP's modelling guide
// reads too; this file only builds them.

// Returns the SCREEN ids (not the cinema root): each screen is its own "venue" in the seat
// booker, so its two showtimes become the selectable slot pills. Booking against the cinema
// root instead would use its 08:00–01:00 umbrella window, under which no seat is free for the
// whole slot, which is why every seat used to read unavailable.
export async function seedCinema(): Promise<string[]> {
  const existing = await findRootByName(NAME);
  if (existing) {
    const rows = await dt.resources.get({ parentId: existing });
    // Δt answers in no fixed order, and the page opens on the first screen.
    const screens = SCREENS.flatMap(({ film, firstShow }) => rows.filter((r) => r.name?.endsWith(film)).map(({ id }) => ({ id, firstShow })));
    // Roof before rooms: extend the cinema's umbrella window before the screens that sit under it.
    await ensureSchedule(existing, HOUSE_HOURS);
    await Promise.all(screens.map(({ id, firstShow }) => ensureSchedule(id, showtimes(firstShow))));
    return screens.map((s) => s.id);
  }

  const base = baseMs();
  const cinema = await createVenue(NAME, BUFFER_MINUTES);

  await ensureSchedule(cinema.id, HOUSE_HOURS);

  const screenIds: string[] = [];
  for (let i = 0; i < SCREENS.length; i++) {
    const { film, firstShow } = SCREENS[i];
    const screen = await createVenue(`Screen ${i + 1} · ${film}`, BUFFER_MINUTES, cinema.id);
    screenIds.push(screen.id);
    const seats = await createSeats(screen.id, SEAT_ROWS, SEAT_NUMBERS, BUFFER_MINUTES);
    await ensureSchedule(screen.id, showtimes(firstShow));
    // Each screen's first showtime opens partly sold.
    await prebookSeats(seats, 6 + i * 2, base + firstShow * 3_600_000, RUNTIME, "Sold");
  }

  return screenIds;
}
