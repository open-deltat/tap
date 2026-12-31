import { describe, expect, test } from "bun:test";
import { sqlstateOf } from "@open-deltat/client";
import { holdSlot } from "../bookable-service";
import { BEN, MIN, T } from "./meeting-fixtures";
import { GUEST, setupPasses } from "./pass-fixtures";

// The booking page and the booking-pass tools once answered every refused hold with "someone else is
// holding it", a booked time and an outage included. They say what deltat said, and nothing when it
// did not say.

const refusal = (blockedBy?: "hold" | "booking") =>
  Object.assign(new Error("span is already allocated"), {
    code: "40001",
    detail: JSON.stringify({
      deltat: 1,
      requested: { start: T, end: T + 30 * MIN },
      alternatives: [],
      ...(blockedBy ? { blocked_by: blockedBy } : {}),
    }),
  });

const HELD = "Someone else is holding that time right now. Pick another, or try again in a few minutes: a hold runs out on its own.";
const BOOKED = "That time is already booked. Pick another.";
const UNKNOWN = "That time could not be held. Pick another.";

const cases: [string, Error, string][] = [
  ["a hold in the way", refusal("hold"), HELD],
  ["a booking in the way", refusal("booking"), BOOKED],
  ["a server that did not say", refusal(), UNKNOWN],
  ["a lost connection", new Error("read ECONNRESET"), UNKNOWN],
];

describe("a refused hold", () => {
  test.each(cases)("on the booking page: %s", async (_, err, error) => {
    const { dt, registry, openHolds, requests, details, payments, now } = setupPasses();
    registry.updateOwned("cal2", BEN, { slotMinutes: 30 });
    dt.holds.place = () => Promise.reject(err);
    expect(await holdSlot({ dt, registry, openHolds, requests, details, payments, now }, "cal2", T, T + 30 * MIN, GUEST)).toEqual({
      ok: false,
      error,
      // Whoever asked for anyone who is free then gets the next one. After an outage there is no next one.
      ...(sqlstateOf(err) && { isTaken: true }),
    });
  });

  test.each(cases)("with a booking pass: %s", async (_, err, error) => {
    const { dt, passes, mint } = setupPasses();
    const { token } = mint();
    dt.holds.place = () => Promise.reject(err);
    expect(await passes.hold({ token, caller: GUEST, start: T })).toEqual({ ok: false, error });
  });
});
