import { afterAll } from "bun:test";
import { ulid } from "ulid";
import { DeltaT, sqlstateOf } from "../../src/index.js";

// Shared by the setups in this folder: one file per kind of business, each test a day on which
// something goes wrong there. Run them with
//   DELTAT_INTEGRATION_PORT=5433 bun test packages/client/integration/setups/

const PORT = process.env.DELTAT_INTEGRATION_PORT;
export const offline = !PORT;

/** What deltat says no with. */
export const TAKEN = "40001";
export const CLOSED = "23514";

export function connect(): DeltaT {
  const db = new DeltaT({
    host: process.env.DELTAT_INTEGRATION_HOST ?? "127.0.0.1",
    port: Number(PORT || 5433),
    database: `it_${ulid()}`,
    password: process.env.DELTAT_INTEGRATION_PASSWORD ?? "deltat",
  });
  afterAll(() => db.close());
  return db;
}

const HOUR = 3_600_000;
const MONDAY = Date.UTC(2036, 0, 7);
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Day = (typeof DAYS)[number];

/** A time that week, in hours: 9.5 is 9:30, and 25 is 1:00 the next day. */
export const at = (day: Day, hour: number): number => MONDAY + (DAYS.indexOf(day) * 24 + hour) * HOUR;
export const from = (day: Day, start: number, end: number) => ({ start: at(day, start), end: at(day, end) });
export const nights = (arrives: Day, leaves: Day) => ({ start: at(arrives, 15), end: at(leaves, 11) });
export const WEEK = { start: at("mon", 0), end: at("sun", 24) };

export const outcome = (call: Promise<unknown>): Promise<string | undefined> => call.then(() => "ok", sqlstateOf);

/** How often each outcome came, for many people at once. */
export async function tally(calls: readonly Promise<unknown>[]): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const said of await Promise.all(calls.map(outcome))) counts[said ?? "unknown"] = (counts[said ?? "unknown"] ?? 0) + 1;
  return counts;
}

export const people = <T>(count: number, each: (person: number) => T): T[] => Array.from({ length: count }, (_, i) => each(i));
