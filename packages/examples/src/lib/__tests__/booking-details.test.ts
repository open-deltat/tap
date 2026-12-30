import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { DetailsFull, isOpaqueRef, openBookingDetailsStore, opaqueRef, whoBooked, type BookingDetails } from "../booking-details";
import { rowsOnDisk, withFullDisk } from "./database-fixtures";
import { tmpPath } from "./meeting-fixtures";

// deltat holds time only. Who booked (name, email, note) is app data keyed by the kernel booking id,
// so it can be read, shown to the owner, and erased without touching the WAL.

const HOUR = 3_600_000;
const NOW = Date.UTC(2036, 0, 5, 8);

const row = (over: Partial<BookingDetails> = {}): BookingDetails => ({
  bookingId: "b1",
  calendarId: "cal1",
  account: "https://issuer.test#anna",
  name: "Anna Example",
  email: "anna@example.com",
  note: null,
  source: "web",
  createdAt: NOW,
  ...over,
});

describe("the booking-details store", () => {
  test("a row is kept by booking id, survives a reopen, and lists per calendar", async () => {
    const path = tmpPath(`details_${crypto.randomUUID()}`);
    const store = openBookingDetailsStore(path, { now: () => NOW });
    await store.put(row());
    await store.put(row({ bookingId: "b2", calendarId: "cal2", name: "Ben" }));
    const reopened = openBookingDetailsStore(path, { now: () => NOW });
    expect(await reopened.get("b1")).toEqual(row());
    expect((await reopened.forCalendar("cal1")).map((d) => d.bookingId)).toEqual(["b1"]);
  });

  test("a row written before bookings had an account is kept, and belongs to nobody", async () => {
    const path = tmpPath(`details_${crypto.randomUUID()}`);
    const { account: _, ...old } = row();
    await Bun.write(path, JSON.stringify({ version: 1, rows: [old] }));
    expect(await openBookingDetailsStore(path, { now: () => NOW }).get("b1")).toEqual(row({ account: null }));
  });

  test("after the sign-in address has changed, somebody still finds what they booked before, and nobody else does", async () => {
    const path = tmpPath(`details_${crypto.randomUUID()}`);
    const [before, after] = ["https://old.test#anna", "https://new.test#anna"];
    await openBookingDetailsStore(path, { now: () => NOW }).put(row({ account: before }), row({ bookingId: "b2", account: "https://old.test#ben" }));
    const store = openBookingDetailsStore(path, { now: () => NOW, canonicalAccount: (account) => account.replace("https://old.test", "https://new.test") });
    await store.put(row({ bookingId: "b3", account: after }));
    expect((await store.forAccount(after)).map((d) => [d.bookingId, d.account])).toEqual([["b1", after], ["b3", after]]);
    expect(await store.get("b1")).toEqual(row({ account: after }));
    expect(await store.forAccount(before)).toEqual([]);
  });

  test("rows of a newer version stay in the database while an older one runs, are shown to nobody, and can be erased", async () => {
    const path = tmpPath(`details_${crypto.randomUUID()}`);
    const newer = (bookingId: string, email: string) => ({ ...row({ bookingId, email }), source: "from_the_future", more: { start: 1 } });
    const [cleo, dan, eve] = [newer("n1", "cleo@example.com"), newer("n2", "dan@example.com"), newer("n3", "eve@example.com")];
    await Bun.write(path, JSON.stringify({ version: 1, rows: [cleo, dan, eve] }));

    const store = openBookingDetailsStore(path, { now: () => NOW });
    await store.put(row());
    expect(rowsOnDisk(path)).toEqual([cleo, dan, eve, row()]);
    expect(await store.get("n1")).toBeUndefined();
    expect((await store.forCalendar("cal1")).map((d) => d.bookingId)).toEqual(["b1"]);

    expect(await store.erase({ email: "Dan@Example.com" })).toBe(1);
    expect(await store.erase({ bookingId: "n3" })).toBe(1);
    expect(rowsOnDisk(path)).toEqual([cleo, row()]);
  });

  test("rows of a newer version stay through every other write, whatever shape they have", async () => {
    const path = tmpPath(`details_${crypto.randomUUID()}`);
    const strange = [{ ...row({ bookingId: "n1", createdAt: 1 }), source: "from_the_future" }, { bookingId: "n2", email: ["anna@example.com"] }];
    const old = { ...row({ bookingId: "old", createdAt: 1 }), oldEntry: { label: "ref_1", start: 1, end: 2, wholeDay: false, places: 1, lacks: [] } };
    // A booking that both versions wrote: this one goes by what it can read.
    const both = [row({ bookingId: "b2", createdAt: 1 }), { ...row({ bookingId: "b2" }), source: "from_the_future" }];
    await Bun.write(path, JSON.stringify({ version: 1, rows: [...both, ...strange, old] }));

    const [store, other] = [openBookingDetailsStore(path, { now: () => NOW }), openBookingDetailsStore(path, { now: () => NOW })];
    expect((await store.get("b2"))?.source).toBe("web");
    await store.put(row());
    await other.put(row({ name: "Changed" }));
    expect(await store.erase({ bookingId: ["b1"] })).toBe(1);
    expect(await other.sweep(async () => new Set())).toBe(2);
    expect(rowsOnDisk(path)).toEqual(strange);
    expect([await store.forAccount("https://issuer.test#anna"), await store.oldEntries(), await store.forCalendars(["cal1"])]).toEqual([[], [], []]);
    expect(await store.erase({ bookingId: ["n1", "none"] })).toBe(1);
    await other.put(row());
    expect(rowsOnDisk(path)).toEqual([...strange.slice(1), row()]);
  });

  test("one that was erased does not come back from another process that writes all the time", async () => {
    const path = tmpPath(`details_${crypto.randomUUID()}`);
    const newer = Array.from({ length: 100 }, (_, i) => ({ ...row({ bookingId: `n${i}`, email: `n${i}@example.com` }), source: "from_the_future" }));
    await Bun.write(path, JSON.stringify({ version: 1, rows: newer }));
    const store = openBookingDetailsStore(path);
    expect(await store.get("w0")).toBeUndefined();
    const file = JSON.stringify(join(import.meta.dir, "../booking-details.ts"));
    const writer = Bun.spawn([process.execPath, "-e", `const { openBookingDetailsStore } = await import(${file}); const s = openBookingDetailsStore(${JSON.stringify(path)}); for (let i = 0; i < 300; i += 1) { await s.put({ ...${JSON.stringify(row())}, bookingId: "w" + i }); await Bun.sleep(0); }`]);
    while (!(await store.get("w0"))) await Bun.sleep(1);
    for (const { bookingId, email } of newer.slice(1)) {
      await store.erase(Number(bookingId.slice(1)) % 2 ? { email: email ?? "" } : { bookingId });
      await Bun.sleep(0);
    }
    expect(await writer.exited).toBe(0);
    const ids = rowsOnDisk(path).map((d) => (d as BookingDetails).bookingId);
    expect(ids.filter((id) => id.startsWith("n"))).toEqual(["n0"]);
    expect(ids).toHaveLength(301);
  }, 30_000);

  test("erase removes every row for a booking id, or for an email, and says how many", async () => {
    const store = openBookingDetailsStore(tmpPath(`details_${crypto.randomUUID()}`), { now: () => NOW });
    await store.put(row({ bookingId: "b1", email: "Anna@Example.com" }));
    await store.put(row({ bookingId: "b2", email: "anna@example.com" }));
    await store.put(row({ bookingId: "b3", email: "ben@example.com" }));
    expect(await store.erase({ email: "anna@example.com" })).toBe(2);
    expect(await store.erase({ bookingId: "b3" })).toBe(1);
    expect(await store.forCalendar("cal1")).toEqual([]);
  });

  test("several rows in one put, or several ids in one erase, are one write: a disk that fails leaves all as it was", async () => {
    const path = tmpPath(`details_${crypto.randomUUID()}`);
    const store = openBookingDetailsStore(path, { now: () => NOW });
    await store.put(row(), row({ bookingId: "b2" }));
    const both = async () => [store, openBookingDetailsStore(path)].map((s) => s.forCalendar("cal1").then((all) => all.map((d) => [d.bookingId, d.name])));
    const before = [["b1", "Anna Example"], ["b2", "Anna Example"]];
    await withFullDisk(path, async () => {
      await expect(store.put(row({ name: "Changed" }), row({ bookingId: "b3" }))).rejects.toThrow();
      await expect(store.erase({ bookingId: ["b1", "b2"] })).rejects.toThrow();
      expect(await Promise.all(await both())).toEqual([before, before]);
    });
    expect(await store.erase({ bookingId: ["b1", "b2", "none"] })).toBe(2);
    expect(await Promise.all(await both())).toEqual([[], []]);
  });

  test("calendars brought over fill half the store at most, and people can still book then", async () => {
    const store = openBookingDetailsStore(tmpPath(`details_${crypto.randomUUID()}`), { now: () => NOW });
    const copied = (n: number, from: number) => Array.from({ length: n }, (_, i) => row({ bookingId: `i${from + i}`, source: "import", account: null }));
    await store.put(...copied(49_999, 0));
    await expect(store.put(...copied(2, 49_999))).rejects.toThrow(DetailsFull);
    expect(await store.get("i49999")).toBeUndefined();
    await store.put(...copied(1, 49_999));
    await store.put(row({ bookingId: "walk-in" }));
    // Bringing one up to date adds nothing.
    await store.put({ ...row({ bookingId: "i0", source: "import", account: null }), name: "Newer" });
    expect((await store.get("i0"))?.name).toBe("Newer");
  });

  test("rows of a newer version take nobody's room", async () => {
    const path = tmpPath(`details_${crypto.randomUUID()}`);
    const newer = Array.from({ length: 50_000 }, (_, i) => ({ ...row({ bookingId: `n${i}` }), source: "from_the_future" }));
    await Bun.write(path, JSON.stringify({ version: 1, rows: newer }));
    const store = openBookingDetailsStore(path, { now: () => NOW });
    await store.put(row({ bookingId: "i1", source: "import", account: null }));
    expect((await store.get("i1"))?.name).toBe("Anna Example");
  });

  test("the sweep drops rows whose booking the kernel no longer has, once they are past the grace period", async () => {
    const clock = { now: NOW };
    const store = openBookingDetailsStore(tmpPath(`details_${crypto.randomUUID()}`), { now: () => clock.now });
    await store.put(row({ bookingId: "gone", createdAt: NOW - 2 * HOUR }));
    await store.put(row({ bookingId: "live", createdAt: NOW - 2 * HOUR }));
    // Written a moment ago: its booking may be newer than the kernel read the sweep is using.
    await store.put(row({ bookingId: "fresh", createdAt: NOW }));
    const removed = await store.sweep(async (calendarId) => (calendarId === "cal1" ? new Set(["live"]) : null));
    expect(removed).toBe(1);
    expect((await store.forCalendar("cal1")).map((d) => d.bookingId).sort()).toEqual(["fresh", "live"]);
  });

  test("a calendar the sweep cannot read keeps its rows", async () => {
    const store = openBookingDetailsStore(tmpPath(`details_${crypto.randomUUID()}`), { now: () => NOW });
    await store.put(row({ createdAt: NOW - 2 * HOUR }));
    expect(await store.sweep(async () => null)).toBe(0);
    expect(await store.get("b1")).toBeDefined();
  });
});

describe("who booked, as the owner reads it", () => {
  const booking = (label: string | null) => ({ id: "b1", label });

  test("the details row wins", () => {
    expect(whoBooked(booking(opaqueRef()), row())).toEqual({ name: "Anna Example", email: "anna@example.com", note: null, answers: [], legacy: false, guestUntold: false });
  });

  test("an old booking with only a name in its label is read as a legacy name", () => {
    expect(whoBooked(booking("Dana R."), undefined)).toEqual({ name: "Dana R.", email: null, note: null, answers: [], legacy: true, guestUntold: false });
  });

  test("an opaque label is never shown as a name, and no label is nobody", () => {
    expect(whoBooked(booking(opaqueRef()), undefined)).toBeNull();
    expect(whoBooked(booking(null), undefined)).toBeNull();
  });

  test("opaque labels carry nothing about a person and differ every time", () => {
    const a = opaqueRef();
    expect(isOpaqueRef(a)).toBe(true);
    expect(isOpaqueRef("Anna Example")).toBe(false);
    expect(opaqueRef()).not.toBe(a);
  });
});
