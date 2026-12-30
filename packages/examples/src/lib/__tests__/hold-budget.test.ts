import { expect, test } from "bun:test";
import { createHoldBudget } from "../hold-budget";

const HOUR_MS = 3_600_000;

/** What someone with many addresses does: ask until the shared budget is gone. */
function floodFromManyAddresses(check: ReturnType<typeof createHoldBudget>) {
  for (let i = 0; i < 600; i += 1) check({ address: `10.0.${Math.floor(i / 20)}.1` });
}

test("a flood of visitors cannot stop people with an account", () => {
  const check = createHoldBudget(() => 0);
  floodFromManyAddresses(check);
  expect(check({ principalId: "issuer#anna" })).toBe("allowed");
});

test("during a flood a new visitor is asked to sign in, and the next hour is open again", () => {
  const clock = { at: 0 };
  const check = createHoldBudget(() => clock.at);
  floodFromManyAddresses(check);
  expect(check({ address: "192.0.2.7" })).toBe("sign-in");
  clock.at = HOUR_MS;
  expect(check({ address: "192.0.2.7" })).toBe("allowed");
});

test("a group costs as many as are in it, for an account and for a visitor", () => {
  for (const caller of [{ principalId: "issuer#mallory" }, { address: "192.0.2.1" }]) {
    const check = createHoldBudget(() => 0);
    expect([check(caller, 10), check(caller, 6), check(caller, 5), check(caller, 4), check(caller)]).toEqual(["allowed", "allowed", "wait", "allowed", "wait"]);
  }
});

test("one account and one address each stop at their own budget, without touching anyone else's", () => {
  const check = createHoldBudget(() => 0);
  const ask = (caller: Parameters<typeof check>[0]) => Array.from({ length: 700 }, () => check(caller)).filter((v) => v === "allowed").length;
  expect(ask({ principalId: "issuer#mallory" })).toBe(20);
  expect(ask({ address: "192.0.2.1" })).toBe(20);
  expect(check({ address: "192.0.2.1" })).toBe("wait");
  expect(check({ principalId: "issuer#anna" })).toBe("allowed");
  expect(check({ address: "192.0.2.2" })).toBe("allowed");
});
