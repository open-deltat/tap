import { chance, type Weekday } from "@open-deltat/shared/busy-hours";

// Who else comes to the cinema: a quiet afternoon and a full evening. Pure, so that it can be tested.

/** From Sunday: how much of a Friday's audience comes. */
const WEEK: Record<Weekday, number> = { 0: 0.95, 1: 0.85, 2: 0.85, 3: 0.85, 4: 0.95, 5: 1, 6: 1 };

/** The share of the seats people want at a show that begins at `hour`. Above 1 some go home. */
export function demandAt(hour: number, weekday: Weekday): number {
  const usual = hour < 14 ? 0.3 : hour < 16 ? 0.4 : hour < 18 ? 0.85 : hour < 21 ? 1.2 : 0.65;
  return usual * WEEK[weekday];
}

/** How good a seat is, rows from the screen backwards: the middle of the middle goes first. */
function appeal(row: number, rows: number, seat: number, seats: number): number {
  const fromMiddle = Math.abs(seat - (seats - 1) / 2) / (seats / 2);
  const depth = rows > 1 ? row / (rows - 1) : 0;
  return 0.5 * (1 - fromMiddle) + 0.5 * (1 - Math.abs(depth - 0.65));
}

/**
 * The names of the seats taken at one show. People come in twos, so two seats side by side are mostly
 * taken together. The same `key` always gives the same seats.
 */
export function takenSeats(rows: readonly (string | number)[], numbers: readonly (string | number)[], share: number, key: string): string[] {
  const ranked = rows
    .flatMap((row, r) =>
      numbers.map((number, s) => ({
        name: `${row}${number}`,
        pull: chance(`${key} ${row} ${Math.floor(s / 2)}`) + appeal(r, rows.length, s, numbers.length),
      }))
    )
    .sort((a, b) => b.pull - a.pull);
  return ranked.slice(0, Math.round(Math.min(1, share) * ranked.length)).map((seat) => seat.name);
}
