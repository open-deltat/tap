import type { Blocks, Who } from "./blocks";
import { blocks } from "./blocks-live";
import { signsInByItself } from "./own-site";
import { createRateLimiter, type RateLimiter } from "./rate-limit";
import { LIMITS } from "./site-limits";

const HOUR_MS = 3_600_000;

/** Who asks: their account, or null when they are signed out, and the address they come from (`addressBlock`). */
export interface HoldCaller {
  readonly account: string | null;
  readonly address: string;
}
export type HoldVerdict = "allowed" | "wait" | "sign-in";

/** What somebody reads who has to wait and is not blocked. */
export const TOO_MANY_HOLDS = "Too many holds just now. Try again later.";

export interface HoldBudget {
  /** Why this caller can hold and book nothing for a while (blocks.ts), or null. `address` null: not known here. */
  blocked(caller: { readonly account: string | null; readonly address: string | null }): string | null;
  /** Before the hold is placed. Whoever has to wait can be blocked from then on. */
  ask(caller: HoldCaller, seats?: number): HoldVerdict;
  /** After an allowed hold that Δt or the place refused: nothing went off sale, so only the try counts. */
  refused(caller: HoldCaller, seats: number): void;
}

interface Budget {
  readonly limiter: RateLimiter;
  readonly key: string;
  /** Who is blocked when it is empty. Null for the one that everybody shares: signing in leads past it. */
  readonly who: Who | null;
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
 *
 * With `blocks`, whoever empties a budget is blocked, and has a full one again after that: the block
 * takes the place of waiting for the hour to end. Without, or where nobody is blocked for it, they wait.
 */
export function createHoldBudget({ anybodySignsUp, blocks, now = Date.now }: { anybodySignsUp: () => boolean; blocks?: Pick<Blocks, "why" | "tooFast">; now?: () => number }): HoldBudget {
  const upTo = (limit: number) => createRateLimiter({ limit, windowMs: HOUR_MS, now });
  const perAccount = upTo(LIMITS.holdsPerHour);
  const perAddress = upTo(LIMITS.holdsPerHour);
  const anonymous = upTo(LIMITS.holdsPerHourVisitors);
  const acrossAccounts = upTo(LIMITS.holdsPerHourAddress);

  const budgetsOf = ({ account, address }: HoldCaller): Budget[] => {
    const own: Budget[] =
      account !== null
        ? [{ limiter: perAccount, key: account, who: { kind: "account", id: account } }]
        : [
            { limiter: perAddress, key: address, who: { kind: "address", id: address } },
            { limiter: anonymous, key: "all", who: null },
          ];
    return anybodySignsUp() ? [{ limiter: acrossAccounts, key: address, who: { kind: "address", id: address } }, ...own] : own;
  };

  /** An address stops those with an account only where it has a budget for them too. */
  const blocked: HoldBudget["blocked"] = ({ account, address }) =>
    (account === null ? null : (blocks?.why({ kind: "account", id: account }) ?? null)) ??
    (address !== null && (account === null || anybodySignsUp()) ? (blocks?.why({ kind: "address", id: address }) ?? null) : null);

  return {
    blocked,
    ask(caller, seats = 1) {
      if (blocked(caller) !== null) return "wait";
      const asked: Budget[] = [];
      for (const budget of budgetsOf(caller)) {
        if (!budget.limiter.check(budget.key, seats).allowed) {
          for (const { limiter, key } of asked) limiter.forgive(key, seats);
          if (budget.who === null) return "sign-in";
          if (blocks?.tooFast(budget.who)) budget.limiter.forgive(budget.key, Infinity);
          return "wait";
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
export const holdBudget = (shared.__deltatHoldBudget ??= createHoldBudget({ anybodySignsUp: signsInByItself, blocks }));
