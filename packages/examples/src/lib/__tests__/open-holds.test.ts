import { expect, spyOn, test } from "bun:test";
import { MAX_OPEN_HOLDS, openOpenHolds } from "../open-holds";
import { withFullDisk } from "./database-fixtures";
import { ANNA, NOW, tmpPath } from "./meeting-fixtures";

test("a full disk stops neither holding nor letting go, and the limit still counts", async () => {
  const path = tmpPath("open_holds_full");
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const holds = openOpenHolds(path, { now: () => NOW });
  const hold = (holdId: string) => ({ holdId, calendarId: "cal1", start: NOW, end: NOW + 1, expiresAt: NOW + 60_000, account: ANNA });

  await withFullDisk(path, () => {
    for (let i = 0; i < MAX_OPEN_HOLDS; i++) expect(holds.open(hold(`h${i}`)).ok).toBe(true);
    expect(holds.open(hold("one too many")).ok).toBe(false);
    holds.close("h0");
    expect(holds.get("h0")).toBeUndefined();
    expect(holds.open(hold("again")).ok).toBe(true);
  });
  expect(logged).toHaveBeenCalled();
  logged.mockRestore();
});
