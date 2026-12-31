import { bookPicked, holdPicked, type GuestDeps } from "./guest-booking";
import { HOLD_GONE, MAYBE_BOOKED, NOTHING_OPEN, openTime, releaseHold, REQUESTS_ONLY } from "./bookable-service";
import { calendarUid } from "./booking-details";
import { booksAtOnceFrom, CEILINGS } from "./booking-rules";
import { ownersOnly } from "./guest-mail";
import type { HoldBudget } from "./hold-budget";
import { cancelMyBooking, listMyBookings, type MyBookingsDeps } from "./my-bookings";
import { isList } from "./people-list";
import { readPlaceDay } from "./place-service";
import { isDrawn, isListed } from "./place-times";
import { isOwnersOnly, nameTogether, type BookableRecord } from "./public-bookables";
import { slotReadStart } from "./slots";
import { placeOf, showsUnderName } from "./under-name";
import { MAX_MY_BOOKINGS, MAX_PLACES, MAX_SITE_NAME_LENGTH, MAX_SPANS, type AnswerTo, type AnyAnswer, type Ask, type THROUGH } from "./name-wire";

// Answers what delt.at asks for guests who come through this server's name. Everything is decided here,
// by the same services as on this server's own pages: what is free, who holds what, what is booked.
//
// A guest is an account like any other, under an id delt.at made for this server alone. It is written
// with the address of delt.at in front, so it can never be one of this server's own accounts, nor an owner.

export type DeskDeps = GuestDeps &
  MyBookingsDeps & {
    readonly siteName: () => string;
    /** Where the ids of these guests come from, e.g. https://delt.at. */
    readonly from: string;
    readonly budget: HoldBudget;
  };

export interface GuestDesk {
  answer(ask: Ask): Promise<AnyAnswer>;
}

/** A guest known to delt.at, as this server writes it. */
export const guestAccount = (from: string, guest: string): string => `${from}#guest-${guest}`;

const PAID_ELSEWHERE = "This is paid by card when it is booked, and that does not work through this address yet. Ask them directly.";
const PICKED_ELSEWHERE = "Here you pick a person or room, and that does not work through this address yet. Ask them directly.";
const GONE = { kind: "refused", error: HOLD_GONE.error, isLost: true } as const satisfies AnswerTo<"book">;

const DAY_MS = 86_400_000;

export function createGuestDesk(site: DeskDeps): GuestDesk {
  const deps = { ...site, mail: ownersOnly(site.mail) };
  const { dt, registry, details, openHolds, payments, from } = deps;
  const booking = new Map<string, Promise<AnswerTo<"book">>>();

  /** One that is still moving over, or an example, exists only for its owner (getPublicBookable). */
  const shown = (id: string): BookableRecord | undefined => {
    const record = registry.get(id);
    return record && !isOwnersOnly(record) ? record : undefined;
  };

  const through = (record: BookableRecord): (typeof THROUGH)[number] => {
    if (record.bookingMode === "request") return "requests";
    if (isListed(record)) return "people";
    return [record.id, ...(record.floor?.items ?? []).map((i) => i.id)].some((id) => payments.takesPayment(id)) ? "card" : "here";
  };

  function calendar(id: string): AnswerTo<"calendar"> {
    const asked = shown(id);
    const record = asked?.partOf ? shown(asked.partOf) : asked;
    if (!asked || !record) return null;
    const { name, slotMinutes, timezone, priceCents, currency, week, floor } = record;
    const { email, questions, mostTogether } = record.rules;
    const about = { name, slotMinutes, timezone, priceCents, currency, week, asked: { email, questions }, mostTogether, through: through(record) };
    // Its list is not said, so the link of one of them is answered for itself.
    if (isList(floor)) return { ...about, id, pickedId: null, floor: null };
    return { ...about, id: record.id, pickedId: asked.partOf ? id : null, floor };
  }

  // What the owner approves cannot be asked for through this address, so it is not offered here either.
  // Nor can anybody on a list of people or rooms be picked: delt.at would have to know each one's hours.

  async function open(id: string): Promise<AnswerTo<"open">> {
    const now = deps.now();
    const record = shown(id);
    if (!record || record.bookingMode === "request") return { ...NOTHING_OPEN, spans: [], opening: { from: 0, until: 0, full: [] } };
    const { turnoverMinutes, spans, opening } = await openTime(deps, id, slotReadStart(now), now + (CEILINGS.daysAhead + 1) * DAY_MS, null);
    return {
      turnoverMinutes,
      spans: spans.slice(0, MAX_SPANS).map((s): [number, number] => [s.start, s.end]),
      opening: { from: Math.max(opening.from, booksAtOnceFrom(record, now)), until: opening.until, full: [...opening.full] },
    };
  }

  async function day(id: string, on: string): Promise<AnswerTo<"day">> {
    const place = shown(id);
    if (!isDrawn(place)) return { ids: [], times: [] };
    const ids = place.floor.items.map((i) => i.id);
    const at = new Map(ids.map((itemId, i) => [itemId, i]));
    const from = booksAtOnceFrom(place, deps.now());
    const times = (await readPlaceDay(deps, id, on, null)).filter((t) => t.start >= from);
    return { ids, times: times.map((t) => ({ start: t.start, end: t.end, free: t.free.flatMap((itemId) => at.get(itemId) ?? []) })) };
  }

  /**
   * What became of a hold that is not open any more. The guest may be asking because an answer got lost,
   * and "pick another time" would then make them book twice. Who books is written down before the booking
   * is made (book-held.ts), so one that is there is always found, also after this server went down.
   */
  async function whatBecameOf(account: string, holdId: string): Promise<AnswerTo<"book">> {
    // More than one try can have left its rows.
    const tried = (await details.forAccount(account)).filter((d) => d.holdId === holdId);
    const kept = Object.values(await dt.bookings.getMany([...new Set(tried.map((d) => d.calendarId))])).flat();
    const booked = tried.flatMap((d) => kept.find((b) => b.id === d.bookingId) ?? []);
    const [first] = booked;
    return first ? { kind: "booked", bookingId: first.id, calendarUid: calendarUid(first), title: nameTogether(registry, booked.map((b) => b.resourceId)) } : GONE;
  }

  async function book({ guest, id, holdId, name, email, answers, seen }: Extract<Ask, { kind: "book" }>): Promise<AnswerTo<"book">> {
    const account = guestAccount(from, guest);
    const hold = openHolds.get(holdId);
    if (!hold) return whatBecameOf(account, holdId);
    // Somebody else's hold gives the same answer as none, and tells nothing about it.
    if (hold.account !== account) return GONE;
    const done = await bookPicked(deps, { account, address: from }, id, { holdId, filled: { name, email, answers }, seen });
    if (done.ok) {
      const { value } = done;
      return value.kind === "booked" ? { kind: "booked", bookingId: value.bookingId, calendarUid: value.calendarUid, title: value.title } : value;
    }
    if (done.error === MAYBE_BOOKED) return { kind: "unclear" };
    if (done.error === HOLD_GONE.error) return whatBecameOf(account, holdId);
    const { error, fields, asked, isLost } = done;
    return { kind: "refused", error, fields: fields && { ...fields }, asked, isLost };
  }

  return {
    async answer(ask) {
      switch (ask.kind) {
        case "alive":
          return null;
        case "home":
          return {
            site: deps.siteName().slice(0, MAX_SITE_NAME_LENGTH),
            places: registry.list().filter(showsUnderName).slice(0, MAX_PLACES).map(placeOf),
          } satisfies AnswerTo<"home">;
        case "calendar":
          return calendar(ask.id);
        case "open":
          return open(ask.id);
        case "day":
          return day(ask.id, ask.day);
        case "hold": {
          const records = ask.ids.flatMap((id) => registry.get(id) ?? []);
          if (records.some((r) => r.bookingMode === "request")) return { ok: false, error: REQUESTS_ONLY };
          if (records.some((r) => isListed(r.partOf === null ? r : registry.get(r.partOf)))) return { ok: false, error: PICKED_ELSEWHERE };
          if (ask.ids.some((id) => payments.takesPayment(id))) return { ok: false, error: PAID_ELSEWHERE };
          // delt.at says who the guest is and never where they are, and there an account takes a real address.
          const held = await holdPicked({ ...deps, canSignIn: false }, { account: guestAccount(from, ask.guest), address: from }, ask.ids, ask.start, ask.end);
          if (!held.ok) return { ok: false, error: held.error };
          const { holdId, expiresAt, cancel } = held.value;
          return { ok: true, value: { holdId, forMs: Math.max(1, expiresAt - deps.now()), cancel } };
        }
        case "book": {
          // delt.at asks again when it hears nothing. Both get the answer of the one booking, and nobody but this guest does.
          const theirs = `${ask.guest} ${ask.holdId}`;
          const running = booking.get(theirs);
          if (running) return running;
          const done = book(ask).finally(() => booking.delete(theirs));
          booking.set(theirs, done);
          return done;
        }
        case "release":
          await releaseHold(deps, ask.id, ask.holdId);
          return null;
        case "mine": {
          const mine = await listMyBookings(deps, guestAccount(from, ask.guest));
          if (!mine.ok) return { ok: false, error: mine.error };
          return {
            ok: true,
            value: mine.value.slice(0, MAX_MY_BOOKINGS).map(({ id, calendarId, calendarName, timezone, start, end, started, canCancel, cancel, paid }) => ({
              ...{ id, calendarId, calendarName, timezone, start, end, started, canCancel, cancel, paid },
            })),
          };
        }
        case "cancel":
          return cancelMyBooking(deps, guestAccount(from, ask.guest), ask.bookingId);
      }
    },
  };
}
