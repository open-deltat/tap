import { expect, test } from "bun:test";
import { holdNeedsSignIn } from "../bookable-service";

// "Booking needs an account" is checked where a hold is placed, never only in the UI. The /ws bridge
// cannot see the site session, so it asks the same question with signedIn = false and refuses: an
// unauthenticated hold must never land where the owner asked for sign-in, or on a time that costs money.

const record = (requireLoginToBook: boolean, priceCents: number | null = null) => ({ requireLoginToBook, priceCents, rules: { bookingsPerPerson: null } });

test("a calendar that needs sign-in refuses a hold from someone signed out", () => {
  expect(holdNeedsSignIn(record(true), false)).toBe(true);
});

test("a price asks for sign-in even where the owner switched it off", () => {
  expect(holdNeedsSignIn(record(false, 4000), false)).toBe(true);
  expect(holdNeedsSignIn(record(false, 4000), true)).toBe(false);
  expect(holdNeedsSignIn(record(false, 0), false)).toBe(false);
});

test("a limit for each person asks for sign-in too, because without an account nobody is counted", () => {
  expect(holdNeedsSignIn({ ...record(false), rules: { bookingsPerPerson: 3 } }, false)).toBe(true);
  expect(holdNeedsSignIn({ ...record(false), rules: { bookingsPerPerson: 3 } }, true)).toBe(false);
});

test("it lets the signed-in through, and anyone through where sign-in is off", () => {
  expect(holdNeedsSignIn(record(true), true)).toBe(false);
  expect(holdNeedsSignIn(record(false), false)).toBe(false);
});

test("an unknown calendar is not this gate's call (the hold path refuses it as gone)", () => {
  expect(holdNeedsSignIn(undefined, false)).toBe(false);
});
