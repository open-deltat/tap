import { signsInByItself } from "./own-site";
import { createRateLimiter, type RateLimiter } from "./rate-limit";

const HOUR_MS = 3_600_000;
const PER_CALLER = 20;
const ALL_ANONYMOUS = 600;
/** One hold every 90 seconds: a clubhouse on one address gets through a busy evening. */
const PER_ADDRESS_WITH_ACCOUNTS = 40;

/** Who asks: their account, or null when they are signed out, and the address they come from (`addressBlock`). */
export interface HoldCaller {
  readonly account: string | null;
  readonly address: string;
}
export type HoldVerdict = "allowed" | "wait" | "sign-in";

export interface HoldBudget {
  /** Before the hold is placed. */
  ask(caller: HoldCaller, seats?: number): HoldVerdict;
  /** After an allowed hold that Δt or the place refused: nothing went off sale, so only the try counts. */
  refused(caller: HoldCaller, seats: number): void;
}

interface Budget {
  readonly limiter: RateLimiter;
  readonly key: string;
  readonly whenEmpty: Exclude<HoldVerdict, "allowed">;
}

/**
 * Who may place another hold. A hold is free to ask for and takes a real time off sale, so each
 * caller gets a budget: an account by its id, a visitor by address.
 *
 * Addresses can be forged or rented, so visitors also share one budget. Signed-in people are never
 * charged to it: if they were, whoever emptied it would have stopped all booking for an hour. With
 * it empty, a visitor is asked to sign in, and booking stays open for everyone who does.
 *
 * An account is worth a budget of its own only where getting one takes a real email address. Where
 * `anybodySignsUp` with whatever they type, all accounts at one address also share a budget.
 *
 * A group costs as many as the tables or seats in it. An owner on their own calendars is not asked
 * (`ownsAll`, bookable-service.ts).
 */
export function createHoldBudget({ anybodySignsUp, now = Date.now }: { anybodySignsUp: () => boolean; now?: () => number }): HoldBudget {
  const upTo = (limit: number) => createRateLimiter({ limit, windowMs: HOUR_MS, now });
  const perAccount = upTo(PER_CALLER);
  const perAddress = upTo(PER_CALLER);
  const anonymous = upTo(ALL_ANONYMOUS);
  const acrossAccounts = upTo(PER_ADDRESS_WITH_ACCOUNTS);

  const budgetsOf = ({ account, address }: HoldCaller): Budget[] => {
    const own: Budget[] =
      account !== null
        ? [{ limiter: perAccount, key: account, whenEmpty: "wait" }]
        : [
            { limiter: perAddress, key: address, whenEmpty: "wait" },
            { limiter: anonymous, key: "all", whenEmpty: "sign-in" },
          ];
    return anybodySignsUp() ? [{ limiter: acrossAccounts, key: address, whenEmpty: "wait" }, ...own] : own;
  };

  return {
    ask(caller, seats = 1) {
      const asked: Budget[] = [];
      for (const budget of budgetsOf(caller)) {
        if (!budget.limiter.check(budget.key, seats).allowed) {
          for (const { limiter, key } of asked) limiter.forgive(key, seats);
          return budget.whenEmpty;
        }
        asked.push(budget);
      }
      return "allowed";
    },
    refused(caller, seats) {
      for (const { limiter, key } of budgetsOf(caller)) limiter.forgive(key, seats - 1);
    },
  };
}

// One budget however somebody asks, on the site or through an assistant. On globalThis for the
// registry's reason (public-registry.ts).
const shared = globalThis as typeof globalThis & { __deltatHoldBudget?: HoldBudget };
export const holdBudget = (shared.__deltatHoldBudget ??= createHoldBudget({ anybodySignsUp: signsInByItself }));
