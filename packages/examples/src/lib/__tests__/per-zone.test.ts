import { expect, test } from "bun:test";
import { perZone } from "../per-zone";

test("each time zone has its own format, made once however it is spelled", () => {
  const clock = perZone("en-GB", { hour: "2-digit", minute: "2-digit" });
  const noon = Date.UTC(2027, 0, 13, 12);
  expect(["Europe/Berlin", "Asia/Kathmandu", "UTC"].map((zone) => clock(zone).format(noon))).toEqual(["13:00", "17:45", "12:00"]);
  expect(clock("europe/BERLIN")).toBe(clock("Europe/Berlin"));
  expect(() => clock("Europe/Nowhere")).toThrow(RangeError);
});
