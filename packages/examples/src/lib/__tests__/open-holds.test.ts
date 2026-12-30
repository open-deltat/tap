import { expect, spyOn, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { CEILINGS } from "../booking-rules";
import { openOpenHolds, type OpenHold } from "../open-holds";
import { ANNA, NOW, tmpPath } from "./meeting-fixtures";

test("a full disk stops neither holding nor letting go, and the limit still counts", () => {
  const path = tmpPath("open_holds_full");
  // A folder where the file should go: every write fails, as on a full disk.
  mkdirSync(`${path}.tmp`, { recursive: true });
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const holds = openOpenHolds(path, { now: () => NOW });
  const hold = (holdId: string): OpenHold => ({
    ...{ holdId, calendarId: "cal1", start: NOW, end: NOW + 1, expiresAt: NOW + 60_000, account: ANNA },
    ...{ more: [], label: `ref_${holdId}`, heldAt: NOW, cancel: { kind: "always" } },
  });

  for (let i = 0; i < CEILINGS.holdsPerAccount; i++) expect(holds.open(hold(`h${i}`)).ok).toBe(true);
  expect(holds.open(hold("one too many")).ok).toBe(false);
  holds.close("h0");
  expect(holds.get("h0")).toBeUndefined();
  expect(holds.open(hold("again")).ok).toBe(true);
  expect(logged).toHaveBeenCalled();
  logged.mockRestore();
});
