import type { Held } from "./anyone-free";
import { SIGN_IN_REQUIRED, type OpenTime, type Outcome } from "./bookable-service";
import { DEFAULT_RULES } from "./booking-rules";
import { DEFAULT_DISPLAY } from "./calendar-displays";
import { farId, isDeltatId, type FarId } from "./far-id";
import type { FloorPlan } from "./floor-plan";
import type { Confirmation, ToBook } from "./guest-booking";
import type { MailReach } from "./guest-mail";
import { TOO_MANY_HOLDS, type HoldBudget, type HoldCaller } from "./hold-budget";
import type { MyBooking } from "./my-bookings";
import type { NameHub, Reply } from "./name-hub";
import { Ask, type FarCalendar, type Place, type Read } from "./name-wire";
import type { PlaceTime } from "./place-times";
import type { BookableRecord } from "./public-bookables";
import type { RateLimiter } from "./rate-limit";

// The booking page of a calendar that is on its owner's own server: the same questions as for a
// calendar of this site, asked over the connection that server keeps open (name-hub.ts). Nothing is
// remembered here. What comes back is this site's own types, with the name in front of every id
// (far-id.ts), so the page does not have to know the difference.

export interface FarDeps {
  /** Null where nobody can have a name. */
  readonly hub: () => NameHub | null;
  readonly budget: HoldBudget;
  /** Reads per visitor's address. */
  readonly reads: RateLimiter;
}

export type NotReached = "unavailable" | "away" | "busy" | "lost";
type Found<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly why: NotReached };
type ReadKind = "home" | "calendar" | "open" | "day";

export const notReached = (name: string, why: NotReached): string =>
  ({
    unavailable: "This address is not available any more. If you have a booking, it still stands: ask them directly.",
    away: `${name} cannot be reached right now. Try again in a few minutes.`,
    busy: "Too many people are asking right now. Try again in a moment.",
    lost: `${name} did not answer. Try again in a moment.`,
  })[why];

const floorAt = (name: string, floor: FloorPlan): FloorPlan => ({ ...floor, items: floor.items.map((i) => ({ ...i, id: farId(name, i.id) })) });

const recordAt = (name: string, { id, floor, name: called, slotMinutes, timezone, priceCents, currency, week, asked, mostTogether }: FarCalendar): BookableRecord => ({
  ...{ id: farId(name, id), name: called, slotMinutes, timezone, priceCents, currency, week },
  floor: floor && floorAt(name, floor),
  createdAt: 0,
  // Their server names no calendar before it is open, and no example (guest-desk.ts).
  notOpenYet: null,
  example: false,
  requireLoginToBook: true,
  bookingMode: "instant",
  // What the page has to show. Their server goes by its own.
  rules: { ...DEFAULT_RULES, ...asked, mostTogether },
  rulesUnread: false,
  display: DEFAULT_DISPLAY,
  listing: null,
  underName: false,
  partOf: null,
});

export function createFarBookings({ hub, budget, reads }: FarDeps) {
  async function read<K extends ReadKind>(name: string, visitor: string, question: Extract<Ask, { kind: K }>): Promise<Reply<Read<K>>> {
    const asked = hub();
    if (!asked) return { ok: false, why: "unavailable" };
    if (!reads.check(visitor).allowed) return { ok: false, why: "busy" };
    const reply: Reply<Read<Ask["kind"]>> = await asked.ask<Ask>(name, question);
    // The hub has read the answer by the question's kind.
    return reply as Reply<Read<K>>;
  }

  /** The guest on that server, or why they cannot be asked about. */
  function guestAt(name: string, account: string | null): { readonly asked: NameHub; readonly guest: string } | { readonly ok: false; readonly error: string } {
    if (account === null) return SIGN_IN_REQUIRED;
    const asked = hub();
    const guest = asked?.guestOf(name, account);
    return asked && guest ? { asked, guest } : { ok: false, error: notReached(name, "unavailable") };
  }

  return {
    home: (name: string, visitor: string): Promise<Found<{ site: string; places: Place[] }>> => read(name, visitor, { kind: "home" }),

    /** Null for a calendar that is not there. `pickedId`: the link was for this table or seat of it. */
    async calendar({ name, id }: FarId, visitor: string): Promise<Found<{ record: BookableRecord; pickedId: string | null; through: FarCalendar["through"] } | null>> {
      const reply = await read(name, visitor, { kind: "calendar", id });
      if (!reply.ok || reply.value === null) return reply.ok ? { ok: true, value: null } : reply;
      const { pickedId, through } = reply.value;
      return { ok: true, value: { record: recordAt(name, reply.value), pickedId: pickedId && farId(name, pickedId), through } };
    },

    async openTime({ name, id }: FarId, visitor: string): Promise<Found<OpenTime>> {
      const reply = await read(name, visitor, { kind: "open", id });
      return reply.ok ? { ok: true, value: { ...reply.value, spans: reply.value.spans.map(([start, end]) => ({ start, end })) } } : reply;
    },

    async day({ name, id }: FarId, day: string, visitor: string): Promise<Found<PlaceTime[]>> {
      const question = Ask.safeParse({ kind: "day", id, day }).data;
      if (question?.kind !== "day") return { ok: true, value: [] };
      const reply = await read(name, visitor, question);
      if (!reply.ok) return reply;
      const ids = reply.value.ids.map((one) => farId(name, one));
      return { ok: true, value: reply.value.times.map(({ start, end, free }) => ({ start, end, free: free.flatMap((i) => ids[i] ?? []) })) };
    },

    async hold(name: string, ids: readonly string[], start: number, end: number, caller: HoldCaller): Promise<Outcome<Held & { mail: MailReach }>> {
      const who = guestAt(name, caller.account);
      if ("ok" in who) return who;
      const question = Ask.safeParse({ kind: "hold", guest: who.guest, ids, start, end }).data;
      if (question?.kind !== "hold") return { ok: false, error: "That is not one of the times offered here. Pick one from the list." };
      // The owner's server has its own limit. This one is for the guest who goes from name to name.
      if (budget.ask(caller, ids.length) !== "allowed") return { ok: false, error: budget.blocked(caller) ?? TOO_MANY_HOLDS };
      const reply = await who.asked.ask(name, question);
      if (reply.ok && reply.value.ok) {
        const { holdId, forMs, cancel } = reply.value.value;
        return { ok: true, value: { holdId, expiresAt: Date.now() + forMs, cancel, ids: ids.map((id) => farId(name, id)), mail: { kind: "only", email: null } } };
      }
      budget.refused(caller, ids.length);
      // Lost: their server may hold it until the hold runs out, and nobody can use that hold any more.
      if (!reply.ok) return { ok: false, error: reply.why === "lost" ? `${name} did not answer, so this time is not yours yet. Try again in a few minutes.` : notReached(name, reply.why) };
      return reply.value.ok ? { ok: false, error: notReached(name, "lost") } : reply.value;
    },

    async book({ name, id }: FarId, caller: HoldCaller, { holdId, filled, seen }: ToBook): Promise<Outcome<Confirmation>> {
      // Not a refusal: whoever asks a second time must not read it as "not booked".
      const notAsked = (why: string): Outcome<Confirmation> => ({ ok: true, value: { kind: "not_asked", why } });
      const blocked = budget.blocked(caller);
      if (blocked !== null) return notAsked(blocked);
      const { account } = caller;
      const who = guestAt(name, account);
      if ("ok" in who) return notAsked(account === null ? "Your sign-in has ended. Sign in again in another tab, then come back to this one." : who.error);
      const { name: guestName, email = null, answers = {} } = filled;
      const question = Ask.safeParse({ kind: "book", guest: who.guest, id, holdId, name: guestName, email, answers, seen }).data;
      if (question?.kind !== "book") return { ok: false, error: "That could not be read. Check what you filled in." };
      const reply = await who.asked.book(name, question);
      if (!reply.ok) return reply.why === "lost" ? { ok: true, value: { kind: "unclear" } } : notAsked(notReached(name, reply.why));
      const { value } = reply;
      switch (value.kind) {
        case "refused": {
          const { error, fields, asked, isLost } = value;
          return { ok: false, error, fields, asked, isLost };
        }
        case "booked":
          return { ok: true, value: { kind: "booked", bookingId: value.bookingId, calendarUid: value.calendarUid, title: value.title, mailed: false } };
        default:
          return { ok: true, value };
      }
    },

    async release({ name, id }: FarId, holdId: string): Promise<void> {
      if (isDeltatId(holdId)) await hub()?.ask(name, { kind: "release", id, holdId });
    },

    async mine(name: string, account: string): Promise<Outcome<MyBooking[]>> {
      const who = guestAt(name, account);
      if ("ok" in who) return who;
      const reply = await who.asked.ask(name, { kind: "mine", guest: who.guest });
      if (!reply.ok) return { ok: false, error: notReached(name, reply.why) };
      if (!reply.value.ok) return reply.value;
      return {
        ok: true,
        // What they answered stays on that server: 200 bookings with every answer would be megabytes.
        value: reply.value.value.map((b) => ({ ...b, id: farId(name, b.id), calendarId: farId(name, b.calendarId), source: "web", answers: [], example: false })),
      };
    },

    async cancel({ name, id }: FarId, account: string): Promise<Outcome<null>> {
      const who = guestAt(name, account);
      if ("ok" in who) return who;
      const reply = await who.asked.ask(name, { kind: "cancel", guest: who.guest, bookingId: id });
      if (reply.ok) return reply.value;
      // Asked, and no answer: it may be cancelled. Cancelling again is harmless.
      return { ok: false, error: reply.why === "lost" ? `${name} did not answer, so we do not know whether it is cancelled. Try again: that is safe.` : `Nothing was cancelled. ${notReached(name, reply.why)}` };
    },
  };
}

export type FarBookings = ReturnType<typeof createFarBookings>;
