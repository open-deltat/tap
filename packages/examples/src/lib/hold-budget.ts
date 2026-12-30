import { createRateLimiter } from "./rate-limit";

const HOUR_MS = 3_600_000;
const PER_CALLER = 20;
const ALL_ANONYMOUS = 600;

export type HoldCaller = { principalId: string } | { address: string };
export type HoldVerdict = "allowed" | "wait" | "sign-in";

export interface HoldBudget {
  /** Before the hold is placed. */
  ask(caller: HoldCaller, seats?: number): HoldVerdict;
  /** After an allowed hold that Δt or the place refused: nothing went off sale, so only the try counts. */
  refused(caller: HoldCaller, seats: number): void;
}

/**
 * Who may place another hold. A hold is free to ask for and takes a real time off sale, so each
 * caller gets a budget: an account by its id, a visitor by address.
 *
 * Addresses can be forged or rented, so visitors also share one budget. Signed-in people are never
 * charged to it: if they were, whoever emptied it would have stopped all booking for an hour. With
 * it empty, a visitor is asked to sign in, and booking stays open for everyone who does.
 *
 * A group costs as many as the tables or seats in it. An owner on their own calendars is not asked
 * (`ownsAll`, bookable-service.ts).
 */
export function createHoldBudget(now: () => number = Date.now): HoldBudget {
  const perAccount = createRateLimiter({ limit: PER_CALLER, windowMs: HOUR_MS, now });
  const perAddress = createRateLimiter({ limit: PER_CALLER, windowMs: HOUR_MS, now });
  const anonymous = createRateLimiter({ limit: ALL_ANONYMOUS, windowMs: HOUR_MS, now });
  return {
    ask(caller, seats = 1) {
      if ("principalId" in caller) return perAccount.check(caller.principalId, seats).allowed ? "allowed" : "wait";
      if (!perAddress.check(caller.address, seats).allowed) return "wait";
      return anonymous.check("all", seats).allowed ? "allowed" : "sign-in";
    },
    refused(caller, seats) {
      if ("principalId" in caller) return perAccount.forgive(caller.principalId, seats - 1);
      perAddress.forgive(caller.address, seats - 1);
      anonymous.forgive("all", seats - 1);
    },
  };
}

// One budget however somebody asks, on the site or through an assistant. On globalThis for the
// registry's reason (public-registry.ts).
const shared = globalThis as typeof globalThis & { __deltatHoldBudget?: HoldBudget };
export const holdBudget = (shared.__deltatHoldBudget ??= createHoldBudget());
