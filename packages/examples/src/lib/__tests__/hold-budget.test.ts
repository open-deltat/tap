import { expect, test } from "bun:test";
import { createHoldBudget, type HoldBudget, type HoldCaller } from "../hold-budget";

const HOUR_MS = 3_600_000;
const visitor = (address: string): HoldCaller => ({ account: null, address });
const signedIn = (account: string, address = "203.0.113.9"): HoldCaller => ({ account, address });
/** Where the sign-in checks emails, as on delt.at, unless `anybodySignsUp`. */
const budgetAt = (clock: { at: number }, anybodySignsUp = false) => createHoldBudget({ now: () => clock.at, anybodySignsUp: () => anybodySignsUp });
const got = (check: HoldBudget["ask"], caller: HoldCaller, times = 700) => Array.from({ length: times }, () => check(caller)).filter((v) => v === "allowed").length;

/** What someone with many addresses does: ask until the shared budget is gone. */
function floodFromManyAddresses(check: HoldBudget["ask"]) {
  for (let i = 0; i < 600; i += 1) check(visitor(`10.0.${Math.floor(i / 20)}.1`));
}

test("a flood of visitors cannot stop people with an account", () => {
  const { ask: check } = budgetAt({ at: 0 });
  floodFromManyAddresses(check);
  expect(check(signedIn("issuer#anna"))).toBe("allowed");
});

test("during a flood a new visitor is asked to sign in, and the next hour is open again", () => {
  const clock = { at: 0 };
  const { ask: check } = budgetAt(clock);
  floodFromManyAddresses(check);
  expect(check(visitor("192.0.2.7"))).toBe("sign-in");
  clock.at = HOUR_MS;
  expect(check(visitor("192.0.2.7"))).toBe("allowed");
});

test("a group costs as many as are in it, for an account and for a visitor", () => {
  for (const caller of [signedIn("issuer#mallory"), visitor("192.0.2.1")]) {
    const { ask: check } = budgetAt({ at: 0 });
    expect([check(caller, 10), check(caller, 6), check(caller, 5), check(caller, 4), check(caller)]).toEqual(["allowed", "allowed", "wait", "allowed", "wait"]);
  }
});

test("a refused group costs one try, so ten friends can look for another time and a script still stops", () => {
  for (const anybodySignsUp of [false, true]) {
    for (const caller of [signedIn("issuer#anna"), visitor("192.0.2.1")]) {
      const budget = budgetAt({ at: 0 }, anybodySignsUp);
      const tries = Array.from({ length: 40 }, () => {
        const verdict = budget.ask(caller, 10);
        if (verdict === "allowed") budget.refused(caller, 10);
        return verdict;
      });
      expect(tries.filter((v) => v === "allowed")).toHaveLength(11);
    }
  }
});

test("one account and one address each stop at their own budget, without touching anyone else's", () => {
  const { ask: check } = budgetAt({ at: 0 });
  expect(got(check, signedIn("issuer#mallory"))).toBe(20);
  expect(got(check, visitor("192.0.2.1"))).toBe(20);
  expect(check(visitor("192.0.2.1"))).toBe("wait");
  expect(check(signedIn("issuer#anna"))).toBe("allowed");
  expect(check(visitor("192.0.2.2"))).toBe("allowed");
});

test("where anybody can sign up with any email, one address gets 40 an hour across all its accounts", () => {
  const clock = { at: 0 };
  const { ask: check } = budgetAt(clock, true);
  const taken = Array.from({ length: 30 }, (_, i) => got(check, signedIn(`site#fake${i}`, "192.0.2.1"), 20)).reduce((sum, n) => sum + n, 0);
  expect(taken).toBe(40);
  // Signing out does not help, and nobody else is touched.
  expect(check(visitor("192.0.2.1"))).toBe("wait");
  expect(check(signedIn("site#anna", "192.0.2.2"))).toBe("allowed");
  clock.at = HOUR_MS;
  expect(check(signedIn("site#fake1", "192.0.2.1"))).toBe("allowed");
});

test("where the sign-in checks emails, a clubhouse with one address is counted by account alone", () => {
  const { ask: check } = budgetAt({ at: 0 });
  expect(Array.from({ length: 30 }, (_, i) => got(check, signedIn(`issuer#member${i}`, "192.0.2.1"), 20)).reduce((sum, n) => sum + n, 0)).toBe(600);
});

test("being refused takes nothing from the budgets that would have allowed it", () => {
  const { ask: check } = budgetAt({ at: 0 }, true);
  // Ben's own budget stops him each time, which must not eat into what his address has left.
  expect(got(check, signedIn("site#ben", "192.0.2.1"), 100)).toBe(20);
  expect(got(check, signedIn("site#eve", "192.0.2.1"), 15)).toBe(15);
  // Five are left there: ten are refused, and Anna still has all of her own twenty elsewhere.
  expect(check(signedIn("site#anna", "192.0.2.1"), 10)).toBe("wait");
  expect(got(check, signedIn("site#anna", "192.0.2.2"), 30)).toBe(20);
});
