import { expect, spyOn, test } from "bun:test";
import { CEILINGS } from "../booking-rules";
import { openOpenHolds, type OpenHold } from "../open-holds";
import { withFullDisk } from "./database-fixtures";
import { ANNA, NOW, tmpPath } from "./meeting-fixtures";

test("a full disk stops new holds, which then count for nothing, and never letting go", async () => {
  const path = tmpPath("open_holds_full");
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const holds = openOpenHolds(path, { now: () => NOW });
  const hold = (holdId: string): OpenHold => ({
    ...{ holdId, calendarId: "cal1", start: NOW, end: NOW + 1, expiresAt: NOW + 60_000, account: ANNA },
    ...{ more: [], label: `ref_${holdId}`, heldAt: NOW, cancel: { kind: "always" }, isPaying: false },
  });

  expect(holds.open(hold("before")).ok).toBe(true);
  expect(holds.open(hold("paid for")).ok).toBe(true);
  await withFullDisk(path, () => {
    holds.markPaying("paid for");
    expect(holds.get("paid for")?.isPaying).toBe(true);
    holds.close("before");
    expect(holds.get("before")).toBeUndefined();
    expect(holds.open(hold("full"))).toEqual({ ok: false, why: "not_written" });
    expect(holds.get("full")).toBeUndefined();
    holds.close("paid for");
  });
  expect(logged).toHaveBeenCalled();
  for (let i = 0; i < CEILINGS.holdsPerAccount; i++) expect(holds.open(hold(`h${i}`)).ok).toBe(true);
  expect(holds.open(hold("one too many")).ok).toBe(false);
  logged.mockRestore();
});

test("everything about a hold is in the database, and the same after a restart", () => {
  const path = tmpPath("open_holds_whole");
  const hold: OpenHold = {
    ...{ holdId: "h1", calendarId: "t1", start: NOW, end: NOW + 1, expiresAt: NOW + 60_000, account: ANNA },
    ...{ more: [{ calendarId: "t2", holdId: "h2", bookingId: "b2" }], label: "ref_1", heldAt: NOW, cancel: { kind: "until", hours: 24 }, isPaying: false },
  };
  const holds = openOpenHolds(path, { now: () => NOW });
  expect(holds.open(hold).ok).toBe(true);
  expect(openOpenHolds(path, { now: () => NOW }).get("h1")).toEqual(hold);
  holds.markPaying("h1");
  expect(openOpenHolds(path, { now: () => NOW }).get("h1")).toEqual({ ...hold, isPaying: true });
});
