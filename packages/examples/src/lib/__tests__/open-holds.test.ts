import { expect, spyOn, test } from "bun:test";
import { MAX_OPEN_HOLDS, openOpenHolds } from "../open-holds";
import { withFullDisk } from "./database-fixtures";
import { ANNA, NOW, tmpPath } from "./meeting-fixtures";

test("a full disk stops new holds, which then count for nothing, and never letting go", async () => {
  const path = tmpPath("open_holds_full");
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const holds = openOpenHolds(path, { now: () => NOW });
  const hold = (holdId: string) => ({ holdId, calendarId: "cal1", start: NOW, end: NOW + 1, expiresAt: NOW + 60_000, account: ANNA });

  expect(holds.open(hold("before")).ok).toBe(true);
  await withFullDisk(path, () => {
    expect(holds.open(hold("full"))).toEqual({ ok: false, why: "not_written" });
    expect(holds.get("full")).toBeUndefined();
    holds.close("before");
    expect(holds.get("before")).toBeUndefined();
  });
  expect(logged).toHaveBeenCalled();
  for (let i = 0; i < MAX_OPEN_HOLDS; i++) expect(holds.open(hold(`h${i}`)).ok).toBe(true);
  logged.mockRestore();
});
