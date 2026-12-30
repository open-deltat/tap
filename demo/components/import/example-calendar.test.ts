import { expect, test } from "bun:test";
import { readSource } from "@open-deltat/examples/lib/import/read-source";
import { understand } from "@open-deltat/examples/lib/import/understand";
import { exampleIcs } from "./example-calendar";

const DAY = 86_400_000;

/** Whichever day somebody tries it on, the example has to come out whole: no question, nothing left over. */
test.each(Array.from({ length: 7 }, (_, i) => new Date(2027, 2, 8 + i, 15, 30)))("the made-up calendar is understood on %p", async (at) => {
  const now = at.getTime();
  const read = await readSource(new TextEncoder().encode(exampleIcs(at)), { window: { from: now - 90 * DAY, now, until: now + 365 * DAY }, zone: null, fallback: "Europe/Berlin" });
  if (!read.ok) throw new Error(read.error);
  const seen = await understand(read.value, {}, { now, until: "2028-03-01", browserZone: "Europe/Berlin", calendarsLeft: 20 });
  if (!seen.ok || seen.value.state !== "ready") throw new Error("It was not understood.");
  const { summary } = seen.value;
  expect(summary.parts.map((p) => p.name)).toEqual(["Chair 1", "Chair 2"]);
  expect(summary.bookings).toBeGreaterThan(50);
  expect(summary.parts.reduce((n, p) => n + p.bookings, 0)).toBe(summary.bookings);
  expect(read.value.unsure).toEqual([]);
});
