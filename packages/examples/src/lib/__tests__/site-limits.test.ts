import { expect, test } from "bun:test";
import { NO_LIMIT, limitSettings, siteLimits } from "../site-limits";

test("without settings the numbers are delt.at's, and an empty setting is none", () => {
  const usual = siteLimits({});
  expect(usual).toMatchObject({ bookingsPerPerson: 5, bookingsPerAccount: 100, records: 100_000, recordsPerCalendar: 10_000, recordsPerOwner: 25_000, importsPerDay: 10 });
  expect(usual.slotMinutes.at(0)).toBe(5);
  expect(siteLimits({ LIMIT_BOOKINGS_PER_PERSON: "", LIMIT_SLOT_MINUTES: " " })).toEqual(usual);
});

test("whoever runs the site changes each number, and lifts a count", () => {
  const limits = siteLimits({ LIMIT_BOOKINGS_PER_PERSON: "none", LIMIT_BOOKINGS_PER_ACCOUNT: " 7 ", LIMIT_SLOT_MINUTES: "45, 5,45" });
  expect(limits).toMatchObject({ bookingsPerPerson: NO_LIMIT, bookingsPerAccount: 7, slotMinutes: [5, 45] });
});

test.each([
  ["LIMIT_BOOKINGS_PER_PERSON", "five"],
  ["LIMIT_BOOKINGS_PER_PERSON", "0"],
  ["LIMIT_BOOKINGS_PER_PERSON", "-1"],
  ["LIMIT_BOOKINGS_PER_PERSON", "2.5"],
  ["LIMIT_TOGETHER", "none"],
  ["LIMIT_DAYS_AHEAD", "99999"],
  ["LIMIT_SLOT_MINUTES", "30,,60"],
  ["LIMIT_SLOT_MINUTES", "0.001"],
])("%s=%s stays at the usual number, and whoever runs the site is told", (name, value) => {
  const said: string[] = [];
  expect(siteLimits({ [name]: value }, (problem) => said.push(problem))).toEqual(siteLimits({}));
  expect(said).toEqual([expect.stringContaining(name)]);
});

test("the page hands on what is set, and no other setting", () => {
  expect(limitSettings({ SESSION_SECRET: "not for the page", LIMIT_RECORDS: "" })).toBeUndefined();
  const handed = limitSettings({ SESSION_SECRET: "not for the page", LIMIT_RECORDS: "7", LIMIT_SLOT_MINUTES: "20" });
  expect(JSON.parse(handed ?? "")).toEqual({ LIMIT_RECORDS: "7", LIMIT_SLOT_MINUTES: "20" });
});
