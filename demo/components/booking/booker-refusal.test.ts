import { describe, expect, test } from "bun:test";
import { bookingsHref, refusalOf, signInHref, SIGN_IN_TO_BOOK } from "./booker-refusal";
import { openDays, openingDay } from "./open-days";

// A signed-in owner picked a time on their own calendar and got a toast saying "SIGN_IN_REQUIRED".
// A person never sees a code: a sign-in refusal becomes a way forward in the booker, and any other
// code becomes plain words.

describe("what the booker says when a hold is refused", () => {
  test("sign-in required is a way forward, not a message", () => {
    expect(refusalOf("SIGN_IN_REQUIRED")).toEqual({ kind: "sign-in" });
    expect(SIGN_IN_TO_BOOK).toBe("Sign in to book this time.");
  });

  test("a sentence the server wrote for people passes through", () => {
    const text = "That time is already booked. Pick another.";
    expect(refusalOf(text)).toEqual({ kind: "message", text });
  });

  test("any other code becomes plain words, never the code", () => {
    const refused = refusalOf("UNAVAILABLE");
    expect(refused.kind).toBe("message");
    expect(JSON.stringify(refused)).not.toContain("UNAVAILABLE");
  });
});

describe("signing in comes back to the same page and day", () => {
  test("the link returns to this calendar with the day picked", () => {
    const href = signInHref("01CAL", { day: "2036-01-07" });
    const url = new URL(href, "https://delt.at");
    expect(url.pathname).toBe("/auth/login");
    expect(url.searchParams.get("returnTo")).toBe("/b/01CAL?day=2036-01-07");
  });

  test("a table comes back with the exact time", () => {
    const url = new URL(signInHref("01TABLE", { at: 2083226400000 }), "https://delt.at");
    expect(url.searchParams.get("returnTo")).toBe("/b/01TABLE?at=2083226400000");
  });

  test("on somebody's own server it comes back under their name, with every table picked", () => {
    const [one, two] = ["01KDQ0000000000000000000AB", "01KDQ0000000000000000000AC"];
    const url = new URL(signInHref(`club~${one}`, { at: 2083226400000, more: [`club~${two}`] }), "https://delt.at");
    // The page knows its tables with the name in front, so that is how the link has to name them.
    expect(url.searchParams.get("returnTo")).toBe(`/at/club/b/${one}?at=2083226400000&more=club~${two}`);
    expect(bookingsHref(`club~${one}`)).toBe("/at/club/bookings");
    expect(bookingsHref(one)).toBe("/dashboard/bookings");
  });

  test("on the page of an account's short name it comes back there", () => {
    const url = new URL(signInHref("01CAL", { day: "2036-01-07" }, "studio"), "https://delt.at");
    expect(url.searchParams.get("returnTo")).toBe("/at/studio/b/01CAL?day=2036-01-07");
  });

  test("the page reopens on that day when it is still open, else on the first open day", () => {
    const HOUR = 3_600_000;
    const mon = Date.UTC(2036, 0, 7, 9);
    const tue = Date.UTC(2036, 0, 8, 9);
    const spans = [{ start: mon, end: mon + HOUR }, { start: tue, end: tue + HOUR }];
    const now = Date.UTC(2036, 0, 5);
    const opening = { from: now, until: now + 60 * 24 * HOUR, full: [] };
    const { byDay } = openDays({ week: {}, slotMinutes: 30, timezone: "Europe/Berlin" }, { spans, turnoverMinutes: 0, opening }, now);
    expect(openingDay(byDay, "2036-01-05", "2036-01-08")).toBe("2036-01-08");
    expect(openingDay(byDay, "2036-01-05", "2036-01-09")).toBe("2036-01-07");
    expect(openingDay(byDay, "2036-01-05", null)).toBe("2036-01-07");
  });
});
