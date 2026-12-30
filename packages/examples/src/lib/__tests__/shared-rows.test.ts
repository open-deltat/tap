import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openBookingDetailsStore, type BookingDetails } from "../booking-details";
import { openBookableRegistry } from "../public-bookables";
import { sharedRows } from "../shared-rows";
import { BEN, OWNER, tmpPath } from "./meeting-fixtures";

// While a new container takes over from an old one, two processes have the same files open.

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

test("what the other process writes between a store's reading and its writing stays", () => {
  const path = tmpPath(`rows_${crypto.randomUUID()}`);
  const inFile = (): Record<string, string> => JSON.parse(readFileSync(path, "utf-8"));
  const open = (meanwhile: () => void) =>
    sharedRows<string>(path, {
      read: () => new Map(Object.entries(inFile())),
      content(rows) {
        meanwhile();
        return Object.fromEntries(rows);
      },
    });
  const other = open(() => {});
  const theyAdd = (...rows: [string, string][]) => other.write(other.now(), new Map([...other.now(), ...rows]));
  theyAdd(["kept", "1"], ["changed", "1"], ["deleted", "1"], ["theirs", "1"]);
  const left = { times: 2 };
  const frozen = open(() => {
    if (left.times === 0) return;
    left.times -= 1;
    theyAdd(["theirs", "2"], [`new ${left.times}`, "2"]);
  });
  const rows = frozen.now();
  theyAdd(["seen on a second look", "2"]);
  expect(frozen.now().has("seen on a second look")).toBe(true);
  const next = new Map([...rows, ["changed", "mine"]]);
  next.delete("deleted");
  frozen.write(rows, next);
  const all = { kept: "1", changed: "mine", theirs: "2", "seen on a second look": "2", "new 1": "2", "new 0": "2" };
  expect(inFile()).toEqual(all);
  expect(Object.fromEntries(frozen.now())).toEqual(all);
});

test("two processes that write all the time lose nothing of each other", async () => {
  const path = tmpPath(`both_${crypto.randomUUID()}`);
  const store = JSON.stringify(join(import.meta.dir, "../booking-details.ts"));
  const writer = (who: string) =>
    Bun.spawn([process.execPath, "-e", `const { openBookingDetailsStore } = await import(${store}); const s = openBookingDetailsStore(${JSON.stringify(path)}); for (let i = 0; i < 200; i += 1) { await s.put({ ...${JSON.stringify(booking("b"))}, bookingId: "${who}" + i }); await Bun.sleep(0); }`]);
  expect(await Promise.all([writer("older"), writer("newer")].map((p) => p.exited))).toEqual([0, 0]);
  expect(await openBookingDetailsStore(path).forCalendar("c1")).toHaveLength(400);
}, 30_000);

test("a process that died while it had the file to itself holds nobody up for long", async () => {
  const path = tmpPath(`died_${crypto.randomUUID()}`);
  mkdirSync(`${path}.lock`);
  await openBookingDetailsStore(path).put(booking("b1"));
  expect(existsSync(`${path}.lock`)).toBe(false);
  expect(await openBookingDetailsStore(path).get("b1")).toBeDefined();
});

test("a calendar that is not open yet has no hours in the file: a version from before imports would open it", () => {
  const path = tmpPath(`registry_${crypto.randomUUID()}`);
  const week = { 1: [{ start: "09:00", end: "17:00" }] };
  const registry = openBookableRegistry(path);
  registry.register({ ...calendar("c1", OWNER), week, notOpenYet: "old calendar" });
  const inFile = () => JSON.parse(readFileSync(path, "utf-8")).records[0];
  expect(inFile().week).toBeUndefined();
  expect([registry, openBookableRegistry(path)].map((r) => r.get("c1")?.week)).toEqual([week, week]);
  registry.updateOwned("c1", OWNER, { notOpenYet: null });
  expect(inFile()).toMatchObject({ week });
  expect(inFile().weekOnceOpen).toBeUndefined();
  expect(openBookableRegistry(path).get("c1")).toMatchObject({ week, notOpenYet: null });
});

test("a file that is gone or damaged takes nothing with it", () => {
  const quiet = spyOn(console, "error").mockImplementation(() => {});
  const path = tmpPath(`registry_${crypto.randomUUID()}`);
  const registry = openBookableRegistry(path);
  registry.register(calendar("c1", OWNER));
  rmSync(path);
  expect(registry.get("c1")?.name).toBe("c1");
  writeFileSync(path, "{ half a");
  expect(registry.get("c1")?.name).toBe("c1");
  quiet.mockRestore();
});
