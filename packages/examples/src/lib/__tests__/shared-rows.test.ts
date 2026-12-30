import { expect, test } from "bun:test";
import { openBookingDetailsStore, type BookingDetails } from "../booking-details";
import { openBookableRegistry } from "../public-bookables";
import { rowsOnDisk } from "./database-fixtures";
import { BEN, OWNER, tmpPath } from "./meeting-fixtures";

// While a new container takes over from an old one, two processes have the same database open. What two
// real processes do is in database.test.ts.

const calendar = (id: string, owner: string) => ({ id, name: id, slotMinutes: 60, timezone: "Europe/Berlin", owner });
const booking = (bookingId: string): BookingDetails => ({ bookingId, calendarId: "c1", account: null, name: bookingId, email: null, note: null, source: "web", createdAt: 1 });

test("a calendar that the other process made is there, and stays when this one writes", () => {
  const path = tmpPath(`registry_${crypto.randomUUID()}`);
  const [older, newer] = [openBookableRegistry(path), openBookableRegistry(path)];
  older.register(calendar("c1", OWNER));
  expect(newer.get("c1")?.name).toBe("c1");
  newer.register(calendar("c2", BEN));
  older.updateOwned("c1", OWNER, { name: "Studio" });
  expect(openBookableRegistry(path).list().map((r) => r.name).sort()).toEqual(["Studio", "c2"]);
  newer.unregisterOwned("c2", BEN);
  expect(older.get("c2")).toBeUndefined();
});

test("the same for who booked", async () => {
  const path = tmpPath(`details_${crypto.randomUUID()}`);
  const [older, newer] = [openBookingDetailsStore(path), openBookingDetailsStore(path)];
  await older.put(booking("b1"));
  await newer.put(booking("b2"));
  await older.put(booking("b3"));
  expect((await newer.forCalendar("c1")).map((d) => d.bookingId).sort()).toEqual(["b1", "b2", "b3"]);
});

test("a calendar that is not open yet has no hours on the disk: a version from before imports would open it", () => {
  const path = tmpPath(`registry_${crypto.randomUUID()}`);
  const week = { 1: [{ start: "09:00", end: "17:00" }] };
  const registry = openBookableRegistry(path);
  registry.register({ ...calendar("c1", OWNER), week, notOpenYet: "old calendar" });
  const [onDisk] = rowsOnDisk(path);
  expect(onDisk).toMatchObject({ weekOnceOpen: week });
  expect(onDisk).not.toHaveProperty("week");
  expect([registry, openBookableRegistry(path)].map((r) => r.get("c1")?.week)).toEqual([week, week]);
  registry.updateOwned("c1", OWNER, { notOpenYet: null });
  expect(rowsOnDisk(path)).toMatchObject([{ week }]);
  expect(rowsOnDisk(path)[0]).not.toHaveProperty("weekOnceOpen");
  expect(openBookableRegistry(path).get("c1")).toMatchObject({ week, notOpenYet: null });
});
