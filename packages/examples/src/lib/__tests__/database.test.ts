import { expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBookingDetailsStore, type BookingDetails } from "../booking-details";
import { databasePath, findDatabase, openDatabase } from "../database";
import { openBookableRegistry } from "../public-bookables";

const folder = () => mkdtempSync(join(tmpdir(), "tap-database-"));
const booking = (bookingId: string, over: Partial<BookingDetails> = {}): BookingDetails => ({
  bookingId, calendarId: "cal1", account: null, name: "Anna Example", email: "anna@example.com", note: null, source: "web", createdAt: 1, ...over,
});
const LIB = JSON.stringify(join(import.meta.dir, ".."));
/** Another process. `work` has `lib`, the folder of the stores, and `path`, where booking details are. */
const other = (path: string, work: string, env: Record<string, string> = {}) =>
  Bun.spawn([process.execPath, "-e", `const [lib, path] = [${LIB}, ${JSON.stringify(path)}]; const { openBookingDetailsStore } = await import(lib + "/booking-details.ts"); ${work}`], {
    env: { PATH: process.env.PATH, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });

test("two processes that write at the same time both can, and each sees what the other wrote", async () => {
  const path = join(folder(), "details.json");
  const write = (who: string) => other(path, `const store = openBookingDetailsStore(path); for (let i = 0; i < 100; i += 1) await store.put({ ...${JSON.stringify(booking(""))}, bookingId: "${who}" + i });`);
  const both = [write("older"), write("newer")];
  expect(await Promise.all(both.map(async (p) => [await p.exited, await new Response(p.stderr).text()]))).toEqual([[0, ""], [0, ""]]);
  const here = openBookingDetailsStore(path, { now: () => 1 });
  expect(await here.forCalendar("cal1")).toHaveLength(200);
  const third = other(path, `await openBookingDetailsStore(path).put({ ...${JSON.stringify(booking("third"))} });`);
  expect(await third.exited).toBe(0);
  expect((await here.get("third"))?.name).toBe("Anna Example");
}, 30_000);

test("what was confirmed is there after the process was killed", async () => {
  const path = join(folder(), "details.json");
  // It says each id only after the store has answered, as the site answers a guest.
  const writer = other(path, `const store = openBookingDetailsStore(path); for (let i = 0; ; i += 1) { await store.put({ ...${JSON.stringify(booking(""))}, bookingId: "b" + i }); require("node:fs").writeSync(1, "b" + i + "\\n"); }`);
  const said: string[] = [];
  const reading = (async () => {
    for await (const part of writer.stdout) said.push(new TextDecoder().decode(part));
  })();
  while (said.length < 5) await Bun.sleep(5);
  writer.kill(9);
  await reading;
  const confirmed = said.join("").split("\n").slice(0, -1);
  const there = new Set((await openBookingDetailsStore(path, { now: () => 1 }).forCalendar("cal1")).map((d) => d.bookingId));
  expect(confirmed.length).toBeGreaterThan(4);
  expect(confirmed.filter((id) => !there.has(id))).toEqual([]);
}, 30_000);

test("a process that died while it had the database to itself holds nobody up, and what it had not finished is not there", async () => {
  const path = join(folder(), "details.json");
  const store = openBookingDetailsStore(path, { now: () => 1 });
  await store.put(booking("b1"));
  const holder = other(path, `const { openDatabase } = await import(lib + "/database.ts"); const store = openBookingDetailsStore(path); openDatabase(require("node:path").dirname(path)).inOneGo(() => { require("node:fs").writeSync(1, "has it"); for (;;) Bun.sleepSync(1000); });`);
  const { value } = await holder.stdout.getReader().read();
  expect(new TextDecoder().decode(value)).toBe("has it");
  holder.kill(9);
  await holder.exited;
  await store.put(booking("b2"));
  expect((await openBookingDetailsStore(path, { now: () => 1 }).forCalendar("cal1")).map((d) => d.bookingId)).toEqual(["b1", "b2"]);
});

test("somebody who was deleted is not on the disk any more once the database was tidied up", async () => {
  const dir = folder();
  const store = openBookingDetailsStore(join(dir, "details.json"), { now: () => 1 });
  await store.put(booking("b1", { name: "Zacharias Unforgotten" }), booking("b2"));
  await store.erase({ bookingId: "b1" });
  openDatabase(dir).tidy();
  const bytes = readdirSync(dir).map((f) => readFileSync(join(dir, f), "latin1")).join("");
  expect(bytes).toContain("Anna Example");
  expect(bytes).not.toContain("Zacharias");
});

test("only the user the site runs as can read the database and what lies beside it", async () => {
  const dir = folder();
  await openBookingDetailsStore(join(dir, "details.json")).put(booking("b1"));
  expect(readdirSync(dir).filter((f) => f.startsWith("tap.sqlite")).sort().map((f) => [f, statSync(join(dir, f)).mode & 0o777])).toEqual([["tap.sqlite", 0o600], ["tap.sqlite-shm", 0o600], ["tap.sqlite-wal", 0o600]]);
});

test("while its file is gone or another one is in its place, nothing is confirmed", async () => {
  const dir = folder();
  const store = openBookingDetailsStore(join(dir, "details.json"), { now: () => 1 });
  await store.put(booking("b1"));
  openDatabase(dir).tidy();
  copyFileSync(databasePath(dir), join(dir, "copy"));
  rmSync(databasePath(dir));
  await expect(store.put(booking("b2"))).rejects.toThrow();
  renameSync(join(dir, "copy"), databasePath(dir));
  await expect(store.put(booking("b2"))).rejects.toThrow();
});

test("one row that cannot be read does not take the others with it", async () => {
  const dir = folder();
  const path = join(dir, "details.json");
  const store = openBookingDetailsStore(path, { now: () => 1 });
  await store.put(booking("b1"), booking("b2"));
  openDatabase(dir).change("details", [["b1", { bookingId: "b1", name: 5 }]], []);
  expect((await store.forCalendar("cal1")).map((d) => d.bookingId)).toEqual(["b2"]);
  expect(await store.get("b1")).toBeUndefined();
});

test("a build of the site reads nothing and makes nothing", async () => {
  const dir = folder();
  const path = join(dir, "registry.json");
  const work = `const { openBookableRegistry } = await import(lib + "/public-bookables.ts"); const registry = openBookableRegistry(path.replace("details", "registry")); process.stdout.write(String(registry.count()));`;
  const build = other(join(dir, "details.json"), work, { NEXT_PHASE: "phase-production-build" });
  expect([await build.exited, await new Response(build.stdout).text()]).toEqual([0, "0"]);
  expect(readdirSync(dir)).toEqual([]);

  // With the records of a developer's own site beside it, they stay as they are.
  openBookableRegistry(path).register({ id: "c1", name: "c1", slotMinutes: 60, timezone: "UTC" });
  const again = other(join(dir, "details.json"), work, { NEXT_PHASE: "phase-production-build" });
  expect([await again.exited, await new Response(again.stdout).text()]).toEqual([0, "0"]);
});

test("asking for what was never written makes no file", async () => {
  const dir = folder();
  const path = join(dir, "details.json");
  expect(await openBookingDetailsStore(path).forCalendar("cal1")).toEqual([]);
  expect(await openBookingDetailsStore(path).erase({ email: "nobody@example.org" })).toBe(0);
  expect([existsSync(databasePath(dir)), findDatabase(dir)]).toEqual([false, null]);
});
