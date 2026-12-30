import { afterEach, expect, test } from "bun:test";
import { dayBounds } from "./time.js";

// The day after a change of clocks used to begin an hour late or early, because every day was taken to
// be 24 hours long. Instants from Python's zoneinfo.

const zoneBefore = process.env.TZ;
afterEach(() => {
  // Set, never deleted: after a delete, older Bun keeps this zone for every later test. UTC is bun test's own.
  process.env.TZ = zoneBefore ?? "UTC";
});

test.each([
  ["Europe/Berlin", "2027-03-28T10:00:00Z", "2027-03-27T23:00:00Z", "2027-03-28T22:00:00Z"],
  ["Europe/Berlin", "2027-10-31T10:00:00Z", "2027-10-30T22:00:00Z", "2027-10-31T23:00:00Z"],
  ["Australia/Lord_Howe", "2027-04-04T03:00:00Z", "2027-04-03T13:00:00Z", "2027-04-04T13:30:00Z"],
  ["America/Santiago", "2027-09-05T15:00:00Z", "2027-09-05T04:00:00Z", "2027-09-06T03:00:00Z"],
  ["Asia/Kolkata", "2027-06-09T10:00:00Z", "2027-06-08T18:30:00Z", "2027-06-09T18:30:00Z"],
])("the local day in %s at %s", (zone, now, start, end) => {
  process.env.TZ = zone;
  expect(dayBounds(new Date(now))).toEqual({ dayStart: Date.parse(start), dayEnd: Date.parse(end) });
});
