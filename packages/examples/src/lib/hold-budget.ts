import { createRateLimiter } from "./rate-limit";

const HOUR_MS = 3_600_000;
const PER_CALLER = 20;
const ALL_ANONYMOUS = 600;

export type HoldCaller = { principalId: string } | { address: string };
export type HoldVerdict = "allowed" | "wait" | "sign-in";

/**
 * Who may place another hold. A hold is free to ask for and takes a real time off sale, so each
 * caller gets a budget: an account by its id, a visitor by address.
 *
 * Addresses can be forged or rented, so visitors also share one budget. Signed-in people are never
 * charged to it: if they were, whoever emptied it would have stopped all booking for an hour. With
 * it empty, a visitor is asked to sign in, and booking stays open for everyone who does.
 *
 * A group is one hold for an account, which can have only so much of a place held at once
 * (open-holds.ts). Nothing else bounds a visitor, so theirs costs as many as the seats in it.
 */
export function createHoldBudget(now: () => number = Date.now): (caller: HoldCaller, seats?: number) => HoldVerdict {
  const perAccount = createRateLimiter({ limit: PER_CALLER, windowMs: HOUR_MS, now });
  const perAddress = createRateLimiter({ limit: PER_CALLER, windowMs: HOUR_MS, now });
  const anonymous = createRateLimiter({ limit: ALL_ANONYMOUS, windowMs: HOUR_MS, now });
  return (caller, seats = 1) => {
    if ("principalId" in caller) return perAccount.check(caller.principalId).allowed ? "allowed" : "wait";
    if (!perAddress.check(caller.address, seats).allowed) return "wait";
    return anonymous.check("all", seats).allowed ? "allowed" : "sign-in";
  };
}

// One budget however somebody asks, on the site or through an assistant. On globalThis for the
// registry's reason (public-registry.ts).
const shared = globalThis as typeof globalThis & { __deltatHoldBudget?: ReturnType<typeof createHoldBudget> };
export const holdBudget = (shared.__deltatHoldBudget ??= createHoldBudget());
