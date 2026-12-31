import { expect, test } from "bun:test";
import { sliceIntoSlots } from "@open-deltat/examples/lib/slots";
import { byHour } from "./slots";

const MINUTE = 60_000;

test("a day of 5-minute times comes by the calendar's own hours, half-hour zones included", () => {
  // 9:00 to 17:00 in India, which is 3:30 UTC on.
  const opens = Date.UTC(2036, 0, 7, 3, 30);
  const slots = sliceIntoSlots([{ start: opens, end: opens + 8 * 60 * MINUTE }], 5 * MINUTE, 0);
  const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", timeZone: "Asia/Kolkata" });
  const hours = byHour(slots, (ms) => clock.format(ms));

  expect(hours.map((h) => h.hour)).toEqual(["09", "10", "11", "12", "13", "14", "15", "16"]);
  expect(hours.every((h) => h.slots.length === 12)).toBe(true);
  expect(hours.flatMap((h) => h.slots)).toEqual(slots);
});

test("an hour without a free time is left out", () => {
  const at = (hour: number) => ({ start: Date.UTC(2036, 0, 7, hour), end: Date.UTC(2036, 0, 7, hour, 5) });
  expect(byHour([at(9), at(11)], (ms) => String(new Date(ms).getUTCHours())).map((h) => h.hour)).toEqual(["9", "11"]);
});
