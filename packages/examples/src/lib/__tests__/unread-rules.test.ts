import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { commitHold, holdSlot, openTime } from "../bookable-service";
import { DEFAULT_RULES, RULES_UNREAD, openingOf } from "../booking-rules";
import { listingsDocument, openSigningKey } from "../network-publish";
import { setOwnedBookingRules } from "../owned-calendar-service";
import { openBookableRegistry } from "../public-bookables";
import { changeOnDisk, rowsOnDisk } from "./database-fixtures";
import { ANNA, MIN, NOW, OWNER, T, tmpPath } from "./meeting-fixtures";
import { GUEST, setupPasses } from "./pass-fixtures";

// A rule that cannot be read may have been a limit. Booking by the usual rules would break it without
// anybody noticing, so nobody books until the owner has looked.

const log = { lines: 0 };
beforeEach(() => {
  log.lines = 0;
  spyOn(console, "error").mockImplementation(() => {
    log.lines += 1;
  });
});
afterEach(() => spyOn(console, "error").mockRestore());

const BROKEN = { bookingsPerDay: "a few", bookingsPerPerson: 3 };

/** cal1 with something in its file that this version cannot read. */
async function broken(mode: "instant" | "request" = "instant", stored: object = { rules: BROKEN }) {
  const s = setupPasses();
  s.registry.updateOwned("cal1", OWNER, { bookingMode: mode });
  const pass = s.mint();
  changeOnDisk(s.registryPath, (r) => (r.id === "cal1" ? { ...r, ...stored } : r));
  return { ...s, pass };
}

describe("rules that cannot be read", () => {
  test("the calendar stays, with the rules that can be read, and says so once in the log", async () => {
    const s = await broken();
    expect(s.registry.get("cal1")).toMatchObject({ rulesUnread: true, rules: { bookingsPerDay: null, bookingsPerPerson: 3 } });
    expect(s.registry.get("cal2")?.rulesUnread).toBe(false);
    expect(log.lines).toBe(1);
  });

  test("nobody but the owner sees a time, holds, books or uses a pass", async () => {
    const s = await broken();
    expect(await holdSlot(s, "cal1", T, T + 30 * MIN, ANNA)).toEqual(RULES_UNREAD);
    expect((await openTime(s, "cal1", T, T + 60 * MIN, ANNA)).opening).toMatchObject({ from: NOW, until: NOW });
    expect(await s.passes.hold({ token: s.pass.token, caller: GUEST, start: T })).toMatchObject(RULES_UNREAD);
    expect(s.state.placed).toEqual([]);
    expect((await holdSlot(s, "cal1", T, T + 30 * MIN, OWNER)).ok).toBe(true);
  });

  test("other sites are not told of the calendar, as of one that is not open yet", async () => {
    const s = await broken();
    const listing = { kind: "sport/tennis-court", place: "Cologne", lat: 50.94, lon: 6.96, website: "https://club.example/" } as const;
    s.registry.updateOwned("cal1", OWNER, { listing });
    const key = await openSigningKey(tmpPath(`unread-key-${crypto.randomUUID()}`));
    const listed = async () => (await listingsDocument({ ...s, key, address: "https://book.club.example", name: "Club", assistants: true, operatorsOnly: true })).listings.length;
    expect(await listed()).toBe(0);
    await setOwnedBookingRules(s, { id: "cal1", owner: OWNER, change: {} });
    expect(await listed()).toBe(1);
  });

  test("a hold from before does not become a booking", async () => {
    const s = await broken();
    expect(await commitHold(s, "cal1", "hold1", "Anna", null, ANNA)).toEqual({ ...RULES_UNREAD, isLost: true });
  });

  test("nobody asks for a time either", async () => {
    const s = await broken("request");
    expect(await s.ask()).toMatchObject(RULES_UNREAD);
    expect(s.requests.listForCalendar("cal1")).toEqual([]);
  });

  test("they stay in the file, also when something else is changed or the server starts again", async () => {
    const s = await broken();
    s.registry.updateOwned("cal1", OWNER, { name: "Renamed" });
    s.registry.register({ id: "cal3", name: "Another", slotMinutes: 30, timezone: "UTC", owner: OWNER });
    await setOwnedBookingRules(s, { id: "cal1", owner: OWNER, mode: "instant", requireLoginToBook: true });
    expect(rowsOnDisk(s.registryPath)).toContainEqual(expect.objectContaining({ id: "cal1", name: "Renamed", rules: BROKEN }));
    expect(openBookableRegistry(s.registryPath).get("cal1")).toMatchObject({ name: "Renamed", rulesUnread: true });
  });

  test("the owner is told, and the calendar opens when they save the rules", async () => {
    const s = await broken();
    const mine = async () => {
      const listed = await s.calendars.list(OWNER);
      return listed.ok ? listed.value.find((c) => c.id === "cal1") : undefined;
    };
    expect((await mine())?.nobodyCanBook).toContain("could not be read");
    expect((await s.calendars.update(OWNER, "cal1", { rules: { bookingsPerDay: 4 } })).ok).toBe(true);
    expect((await mine())?.nobodyCanBook).toBeNull();
    const rules = expect.objectContaining({ bookingsPerDay: 4, bookingsPerPerson: 3 });
    expect(rowsOnDisk(s.registryPath)).toContainEqual(expect.objectContaining({ id: "cal1", rules }));
    expect((await holdSlot(s, "cal1", T, T + 30 * MIN, ANNA)).ok).toBe(true);
  });

  test("also when it was the notice or the days that could not be read", async () => {
    const s = await broken("instant", { rules: { noticeMinutes: "soon", ahead: "a while" } });
    expect(await setOwnedBookingRules(s, { id: "cal1", owner: OWNER, change: { noticeMinutes: 30, ahead: { kind: "days", days: 20 } } })).toMatchObject({ ok: true, value: { rulesUnread: false } });
    expect((await holdSlot(s, "cal1", T, T + 30 * MIN, ANNA)).ok).toBe(true);
  });
});

test("a time zone that cannot be read does not take the owner's other calendars off their list", async () => {
  const s = await broken("instant", { timezone: "Mars/Base" });
  expect((await s.calendars.create(OWNER, { name: "Another", timezone: "UTC" })).ok).toBe(true);
  const listed = await s.calendars.list(OWNER);
  expect(listed.ok && listed.value.map(({ name, nobodyCanBook }) => ({ name, nobodyCanBook }))).toEqual([
    { name: "Another", nobodyCanBook: null },
    { name: "Simon's week", nobodyCanBook: expect.stringContaining("time zone") },
  ]);
});

test("the owner books as far ahead as ever", () => {
  const ruled = { rules: DEFAULT_RULES, timezone: "UTC" };
  expect(openingOf({ ...ruled, rulesUnread: true }, true, NOW)).toEqual(openingOf(ruled, true, NOW));
});
