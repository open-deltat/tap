import { z } from "zod";
import { Price, priceToAsk } from "./agreed-price";
import { holdWhoIsFree, type Held } from "./anyone-free";
import * as service from "./bookable-service";
import type { Outcome } from "./bookable-service";
import { CEILINGS, type Filled } from "./booking-rules";
import { aboutCalendars, type GuestNotes, type MailReach } from "./guest-mail";
import { TOO_MANY_HOLDS, type HoldBudget, type HoldCaller } from "./hold-budget";

// What a guest does on a booking page, with who they are already known: hold, and book at the price they
// saw. The page of this site asks here (actions/public-booking.ts), and so does a guest who comes through
// this server's name at delt.at (guest-desk.ts), so the same limits hold for both.

export type GuestDeps = service.LimitedHoldDeps & { readonly mail: GuestNotes; readonly budget: HoldBudget };

export const PickedIds = z.array(z.string()).min(1, "Pick one.").max(CEILINGS.together, `At most ${CEILINGS.together} can be booked together.`);

/**
 * Hold one time on a calendar, or on several tables or seats of one plan: all of them or none. The id of
 * a calendar with a list of people or rooms asks for whoever is free, and `ids` says who it is. `mail` is
 * who a confirmation can still go to, so that the form can say before booking when none will come.
 */
export async function holdPicked(
  deps: GuestDeps & { /** Whether signing in is possible here, so that asking for it leads somewhere. */ readonly canSignIn: boolean },
  guest: HoldCaller,
  ids: readonly string[],
  start: number,
  end: number
): Promise<Outcome<Held & { mail: MailReach }>> {
  const { account } = guest;
  // Enforced here rather than in the UI, so the booker's sign-in prompt is a courtesy and this is
  // the actual gate.
  if (ids.some((id) => service.holdNeedsSignIn(deps.registry.get(id), account !== null))) return service.SIGN_IN_REQUIRED;
  const blocked = deps.budget.blocked(guest);
  if (blocked !== null) return { ok: false, error: blocked };
  const counted = !service.ownsAll(deps.registry, ids, account);
  const verdict = counted ? deps.budget.ask(guest, ids.length) : "allowed";
  if (verdict === "sign-in" && deps.canSignIn) return service.SIGN_IN_REQUIRED;
  if (verdict !== "allowed") return { ok: false, error: deps.budget.blocked(guest) ?? TOO_MANY_HOLDS };
  const held = await holdWhoIsFree(deps, ids, { start, end }, account);
  if (!held.ok) {
    if (counted) deps.budget.refused(guest, ids.length);
    return held;
  }
  return { ok: true, value: { ...held.value, mail: deps.mail.reach(aboutCalendars(deps.registry, held.value.ids), account) } };
}

type Settled = ({ readonly kind: "booked" } & service.Booked) | { readonly kind: "costs_more"; readonly price: Price };
/** On somebody's own server (far-booking.ts) it can also be that nobody knows, or that this question did not get there. */
export type Confirmation = Settled | { readonly kind: "unclear" } | { readonly kind: "not_asked"; readonly why: string };

/** What was held, what whoever holds it filled in, and the price they saw. */
export interface ToBook {
  readonly holdId: string;
  readonly filled: Filled;
  readonly seen: Price;
}

/** Book what is held at the price the visitor saw, or say what it costs now, with nothing booked, when that is more. */
export async function bookPicked(deps: GuestDeps, guest: HoldCaller, id: string, { holdId, filled, seen }: ToBook): Promise<Outcome<Settled>> {
  const blocked = deps.budget.blocked(guest);
  if (blocked !== null) return { ok: false, error: blocked };
  const agreed = Price.safeParse(seen);
  if (!agreed.success) return { ok: false, error: "Load this page again to see the price." };
  const price = priceToAsk(deps, holdId, agreed.data);
  if (price) return { ok: true, value: { kind: "costs_more", price } };
  const booked = await service.commitHold(deps, id, holdId, filled.name, filled.email ?? null, guest.account, filled.answers);
  return booked.ok ? { ok: true, value: { kind: "booked", ...booked.value } } : booked;
}
