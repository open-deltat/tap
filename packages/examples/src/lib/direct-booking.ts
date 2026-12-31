import type { DeltaT } from "@open-deltat/client";
import { costsMore, priceNow } from "./agreed-price";
import { holdWhoIsFree } from "./anyone-free";
import {
  NOT_OPEN_YET,
  REQUESTS_ONLY,
  commitHold,
  isHiddenFrom,
  openTime,
  ownsAll,
  releaseHold,
  type LimitedHoldDeps,
  type Outcome,
} from "./bookable-service";
import type { GuestNotes } from "./guest-mail";
import { TOO_MANY_HOLDS, type HoldBudget, type HoldCaller } from "./hold-budget";
import { formatMoney } from "./money";
import { cancelMyBooking, listMyBookings,type MyBooking, type MyBookingsDeps } from "./my-bookings";
import { askedOf, isOpenAt, needsApproval, type Asked, type CancelRule } from "./booking-rules";
import { keepsHours, timesIn, wholeDay } from "./offered-times";
import { isList, itemsOf } from "./people-list";
import { readPlaceDay } from "./place-service";
import { isPlace } from "./place-times";
import type { BookableRecord } from "./public-bookables";
import type { Purchases } from "./purchase-service";
import { slotReadStart, type Slot } from "./slots";

// Booking directly for somebody who is signed in but not on the site: what the booking page does, for
// their agent. The same holds, limits, prices and payments, and what is booked is in the same list.

export interface DirectBookingDeps extends LimitedHoldDeps {
  dt: DeltaT;
  payments: Pick<Purchases, "takesPayment" | "start" | "paidFor" | "refundBooking">;
  meetings: MyBookingsDeps["meetings"];
  cancelling: MyBookingsDeps["cancelling"];
  notify: MyBookingsDeps["notify"];
  mail: GuestNotes;
  holdBudget: HoldBudget;
  /** The site's address, for the page a payment comes back to. Null where there is none, and then nothing is paid here. */
  bookingBase: string | null;
  now: () => number;
}

export interface FreeTime extends Slot {
  /** The names of the tables or seats that are free then, or null on a calendar without a plan. */
  readonly free: readonly string[] | null;
  /** The owner has to approve it, so it is asked for and not held. */
  readonly needsApproval: boolean;
}


export interface HeldTime extends Slot {
  readonly holdId: string;
  readonly expiresAt: number;
  readonly calendar: BookableRecord;
  /** The names of what is held on it, or null on a calendar without a plan. */
  readonly names: readonly string[] | null;
  readonly totalCents: number;
  /** Paid by card to be booked. Otherwise a price is paid to the owner directly. */
  readonly paidByCard: boolean;
  readonly asked: Asked;
  /** Until when it can be cancelled once it is booked. */
  readonly cancel: CancelRule;
}

export type Booked = { readonly kind: "booked"; readonly bookingId: string; readonly mailed: boolean } | { readonly kind: "to_pay"; readonly url: string };

export type DirectBookings = ReturnType<typeof createDirectBookings>;

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const NO_SUCH_CALENDAR = "That calendar does not exist.";
const NOT_READ = "That could not be read just now. Try again in a moment.";
const HOLD_GONE = "That hold is not open any more. Look at what is free and hold it again.";

export function createDirectBookings(deps: DirectBookingDeps) {
  const { registry, openHolds, payments, now } = deps;

  /** Why this may not go on, when it costs more now than the person agreed to. */
  const priceRose = (ids: readonly string[], agreedCents: number, currency: string): string | null => {
    const price = priceNow(registry, ids);
    if (!costsMore(price, { amountCents: agreedCents, currency })) return null;
    return `The price is ${formatMoney(price.amountCents, currency)} now, more than the person agreed to. Ask them, then try again with expected_price_cents ${price.amountCents}.`;
  };

  /** The hold, if this account placed it. */
  const mine = (account: string, holdId: string) => {
    const hold = openHolds.get(holdId);
    return hold?.account === account ? hold : undefined;
  };

  return {
    /** The times this account can book on one day (YYYY-MM-DD, by the clock there), and what is free at each. */
    async free(account: string, calendarId: string, day: string): Promise<Outcome<{ calendar: BookableRecord; asked: Asked; times: FreeTime[] }>> {
      const calendar = registry.get(calendarId);
      if (!calendar || isHiddenFrom(registry, calendar, account)) return fail(NO_SUCH_CALENDAR);
      if (calendar.notOpenYet) return fail(NOT_OPEN_YET);
      const isOwner = ownsAll(registry, [calendarId], account);
      if (!isOwner && calendar.bookingMode === "request") return fail(`${REQUESTS_ONLY} Use find_meeting_times and request_meeting.`);
      const read = async (): Promise<FreeTime[]> => {
        if (isPlace(calendar)) {
          const names = new Map(itemsOf(calendar.floor).map((i) => [i.id, i.name]));
          return (await readPlaceDay(deps, calendarId, day, account)).map((t) => ({ ...t, free: t.free.flatMap((id) => names.get(id) ?? []), needsApproval: false }));
        }
        const midnights = wholeDay({ week: {}, timezone: calendar.timezone }, day);
        if (!midnights) return [];
        // A calendar without weekly hours counts its times from its free time, so it is read from where
        // the booking page reads it. One slot further: the last one may end after midnight.
        const from = keepsHours(calendar) ? midnights.start : slotReadStart(now());
        const open = await openTime(deps, calendarId, from, midnights.end + calendar.slotMinutes * 60_000, account);
        const isOpen = isOpenAt(open.opening, calendar.timezone);
        return timesIn(open.spans, calendar, open.turnoverMinutes, midnights)
          .filter((t) => t.start >= now() && isOpen(t.start))
          .map((t) => ({ ...t, free: null, needsApproval: !isOwner && needsApproval(calendar, t.start, now()) }));
      };
      return read().then(
        (times) => ({ ok: true, value: { calendar, asked: askedOf(calendar.rules, isOwner), times } }),
        () => fail(NOT_READ)
      );
    },

    /**
     * Hold one time on a calendar, or on every one of these tables or seats of its plan. Without names, a
     * list of people or rooms gives whoever is free. `agreedCents` is what the person was told it costs,
     * perhaps by another site's search; null when nobody said.
     */
    async hold(
      caller: HoldCaller & { readonly account: string },
      input: { calendarId: string; names: readonly string[]; start: number; agreedCents: number | null }
    ): Promise<Outcome<HeldTime>> {
      const { calendarId, names, start, agreedCents } = input;
      const blocked = deps.holdBudget.blocked(caller);
      if (blocked !== null) return fail(blocked);
      const calendar = registry.get(calendarId);
      if (!calendar || isHiddenFrom(registry, calendar, caller.account)) return fail(NO_SUCH_CALENDAR);
      const byName = new Map(calendar.floor?.items.map((i) => [i.name.toLowerCase(), i.id]));
      const unknown = names.find((name) => !byName.has(name.trim().toLowerCase()));
      if (unknown !== undefined) return fail(`There is no ${unknown} here. find_free_times lists what there is.`);
      const anyone = names.length === 0 && isList(calendar.floor);
      if (calendar.floor && names.length === 0 && !anyone) return fail("Say which tables or seats, by the names find_free_times gives.");
      const picked = calendar.floor && !anyone ? names.flatMap((name) => byName.get(name.trim().toLowerCase()) ?? []) : [calendarId];
      const rose = agreedCents === null || anyone ? null : priceRose(picked, agreedCents, calendar.currency);
      if (rose) return fail(rose);
      const counted = !ownsAll(registry, picked, caller.account);
      if (counted && deps.holdBudget.ask(caller, picked.length) !== "allowed") return fail(deps.holdBudget.blocked(caller) ?? TOO_MANY_HOLDS);
      const end = start + calendar.slotMinutes * 60_000;
      const held = await holdWhoIsFree(deps, picked, { start, end }, caller.account, agreedCents);
      if (!held.ok) {
        if (counted) deps.holdBudget.refused(caller, picked.length);
        return held;
      }
      const { ids } = held.value;
      return {
        ok: true,
        value: {
          ...held.value,
          calendar,
          names: calendar.floor && calendar.floor.items.filter((i) => ids.includes(i.id)).map((i) => i.name),
          start,
          end,
          totalCents: priceNow(registry, ids).amountCents,
          paidByCard: ids.some((id) => payments.takesPayment(id)),
          asked: askedOf(calendar.rules, ownsAll(registry, ids, caller.account)),
        },
      };
    },

    /**
     * Book what this account holds, or say where it is paid for, which books it. The person was told
     * `agreedCents`; if the owner has raised the price since, nothing is booked.
     */
    async book(account: string, input: { holdId: string; name: string; email: string | null; answers?: unknown; agreedCents: number }): Promise<Outcome<Booked>> {
      const { holdId, name, email, answers, agreedCents } = input;
      const blocked = deps.holdBudget.blocked({ account, address: null });
      if (blocked !== null) return fail(blocked);
      const hold = mine(account, holdId);
      if (!hold) return fail(HOLD_GONE);
      const { calendarId } = hold;
      const calendar = registry.get(calendarId);
      if (!calendar) return fail(NO_SUCH_CALENDAR);
      const ids = [hold, ...hold.more].map((h) => h.calendarId);
      const rose = priceRose(ids, agreedCents, calendar.currency);
      if (rose) return fail(rose);
      if (ids.some((id) => payments.takesPayment(id))) {
        if (!deps.bookingBase) return fail("Card payments are not set up on this server.");
        const returnUrl = `${deps.bookingBase}/b/${calendarId}/payment/${holdId}`;
        const started = await payments.start({ calendarId, holdId, bookedBy: name, email, answers, account, returnUrl, agreed: null });
        return started.ok ? { ok: true, value: { kind: "to_pay", url: started.value.url } } : started;
      }
      const booked = await commitHold(deps, calendarId, holdId, name, email, account, answers);
      return booked.ok ? { ok: true, value: { kind: "booked", bookingId: booked.value.bookingId, mailed: booked.value.mailed } } : booked;
    },

    async release(account: string, holdId: string): Promise<Outcome<null>> {
      const hold = mine(account, holdId);
      if (!hold) return fail("That hold is not open any more, so there is nothing to give back.");
      await releaseHold(deps, hold.calendarId, holdId);
      return { ok: true, value: null };
    },

    list: (account: string): Promise<Outcome<MyBooking[]>> => listMyBookings(deps, account),
    cancel: (account: string, bookingId: string): Promise<Outcome<null>> => cancelMyBooking(deps, account, bookingId),
  };
}
