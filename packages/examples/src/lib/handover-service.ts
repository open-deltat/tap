import type { DeltaT } from "@open-deltat/client";
import type { Outcome } from "./bookable-service";
import type { BookingDetailsStore } from "./booking-details";
import { calendarWrites } from "./calendar-writes";
import { inUse, whileClosing } from "./closing";
import { CLAIM_DAYS, isOffered, ownerHash, type HandedOver } from "./handover";
import { hashManageKey, mintManageKey } from "./manage-key";
import { NOT_YOURS } from "./my-calendars";
import { clearOpenHours } from "./open-hours";
import { MAX_ITEMS_PER_OWNER } from "./place-service";
import { resourceIdsOf, type BookableRecord, type BookableRegistry } from "./public-bookables";
import type { PurchaseStore } from "./purchases";
import { LIMITS } from "./site-limits";

// Giving a calendar to somebody else with a link. Whoever holds the link counts: nobody checks that
// they run the business.
//
// What the owner before could do hangs on being the owner, so it ends with that one write. What was
// done in their name earlier is looked at where it is used: a pass (booking-pass-service.ts), a
// message (guest-mail.ts), a payment (purchase-service.ts).

export interface HandoverDeps {
  readonly dt: DeltaT;
  readonly registry: Pick<BookableRegistry, "authorizeOwner" | "handedOver" | "byClaimCode" | "handOver" | "floorItems" | "listOwned">;
  readonly details: Pick<BookingDetailsStore, "passOn" | "forAccount" | "countOn">;
  readonly purchases: Pick<PurchaseStore, "forCalendar" | "forBooking">;
  /** Why this account cannot have one more calendar, or null (MyCalendarsService.noRoomFor). */
  readonly noRoomFor: (account: string) => string | null;
  /** Whether calendars of this account are being brought over at this moment. */
  readonly isImporting: (account: string) => boolean;
  /** Asked as the new owner. */
  readonly revokePasses: (owner: string, calendarId: string) => Promise<Outcome<number>>;
  readonly now?: () => number;
}

/** How a link stands, for the calendar's owner. */
export type OfferView =
  | { readonly kind: "none" }
  /** They have it from somebody else, since then. */
  | { readonly kind: "taken"; readonly at: number }
  | { readonly kind: "open" | "run out"; readonly until: number }
  /** Whoever had it said that the calendar is not theirs. */
  | { readonly kind: "refused"; readonly at: number };

/** What the link opens. */
export type Offered =
  /** Unknown, used, run out and withdrawn: which one is not said. */
  | { readonly kind: "gone" }
  /** Their own link. */
  | { readonly kind: "own"; readonly calendarId: string }
  /** They have it already, from this very link. */
  | { readonly kind: "taken"; readonly calendarId: string }
  | { readonly kind: "offered"; readonly calendar: BookableRecord; readonly turnoverMinutes: number; readonly until: number };

export interface Handovers {
  /** A new link, which ends the one before. The code is in this answer and nowhere else, ever. `closed`: nobody can book until it is taken over. */
  offer(owner: string, calendarId: string): Promise<Outcome<{ code: string; until: number; closed: boolean }>>;
  /** The link works no more. The calendar stays as it is, closed or open. */
  withdraw(owner: string, calendarId: string): Outcome<null>;
  stateOf(owner: string, calendarId: string): Outcome<OfferView>;
  /** When this account gave the calendar away, or null when it never had it. */
  gaveAway(account: string, calendarId: string): number | null;
  look(code: string, account: string | null): Promise<Offered>;
  /** Null for a link that does not work (`gone`). Safe to send again. */
  take(code: string, account: string): Promise<Outcome<{ calendarId: string }> | null>;
  /** "This is not mine, remove it." Its page is hidden, and what guests booked stays booked. False for a link that does not work. */
  refuse(code: string): Promise<boolean>;
}

const DAY_MS = 86_400_000;
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });

const MADE_UP = "This is part of the example, which only you see. Make a calendar of your own, then you can give that one away.";
const STILL_IMPORTING = "This calendar is still moving over from your old one. Switch it over first, then give it away.";
const HELD = "Somebody is booking a time on it right now. Try again in a few minutes.";
const OWN_LINK = "This calendar is yours already, so nothing changed. Send the link to whoever is to have it.";
const PAYING = "Somebody is paying for a time there at this moment. Press again in a minute.";
const COPYING = "Bookings are being copied into this calendar at this moment. Press again in a minute.";
const TOO_MANY_TABLES = `One account can have ${MAX_ITEMS_PER_OWNER} tables, seats, people and rooms in all, and with this calendar it would be more.`;
const TOO_MANY_BOOKINGS = `One owner can have ${LIMITS.recordsPerOwner.toLocaleString("en")} bookings on all their calendars, and with this calendar it would be more. Delete one you no longer need, or try again in a few days.`;

export function createHandovers(deps: HandoverDeps): Handovers {
  const { dt, registry } = deps;
  const now = () => deps.now?.() ?? Date.now();

  /** Why this account cannot take it over now. Asked in the same step that gives it to them. */
  const refusal = ({ record, owner }: HandedOver, account: string): string | null => {
    if (owner === account) return OWN_LINK;
    const noRoom = deps.noRoomFor(account);
    if (noRoom !== null) return noRoom;
    const tables = record.floor?.items.length ?? 0;
    if (tables > 0 && registry.floorItems(account).owned + tables > MAX_ITEMS_PER_OWNER) return TOO_MANY_TABLES;
    const theirs = registry.listOwned(account).flatMap(resourceIdsOf);
    if (deps.details.countOn([...theirs, ...resourceIdsOf(record)]) > LIMITS.recordsPerOwner) return TOO_MANY_BOOKINGS;
    if (deps.isImporting(owner)) return COPYING;
    // The card is reserved for the owner before, and the booking is about to be made.
    const isPaying = resourceIdsOf(record).some((id) => deps.purchases.forCalendar(id).some((p) => p.state.kind === "authorized"));
    return isPaying ? PAYING : null;
  };

  /** The calendar's own entry already keeps everybody out. This only keeps deltat's answer the same. */
  const shut = (record: BookableRecord) =>
    clearOpenHours(dt, record).catch((err: unknown) => {
      console.error(`the hours of ${record.id} are still in deltat, though nobody can book on it:`, err instanceof Error ? err.message : "unknown error");
    });

  /** Whoever has just taken it, asking again because the answer got lost. */
  const hasIt = ({ handover, owner }: HandedOver, account: string): boolean => handover?.state === "taken" && owner === account;

  return {
    async offer(owner, calendarId) {
      if (!registry.authorizeOwner(calendarId, owner)) return fail(NOT_YOURS);
      return calendarWrites(calendarId, async (): Promise<Outcome<{ code: string; until: number; closed: boolean }>> => {
        const record = registry.authorizeOwner(calendarId, owner);
        if (!record) return fail(NOT_YOURS);
        if (record.example) return fail(MADE_UP);
        if (record.notOpenYet !== null && record.notOpenYet !== "prepared") return fail(STILL_IMPORTING);
        const ids = resourceIdsOf(record);
        return whileClosing(ids, async (): Promise<Outcome<{ code: string; until: number; closed: boolean }>> => {
          // Where guests have booked, others go on booking, and all of it goes over together.
          const used = await inUse(dt, ids, now());
          if (used?.why === "held") return fail(HELD);
          const closed = used === null;
          const code = mintManageKey();
          const until = now() + CLAIM_DAYS * DAY_MS;
          const offered = registry.handOver(calendarId, (current) =>
            current.owner === owner ? { handover: { state: "offered", hash: hashManageKey(code), until }, ...(closed && { notOpenYet: "prepared" }) } : null
          );
          if (!offered) return fail(NOT_YOURS);
          if (closed) await shut(record);
          return ok({ code, until, closed: offered.notOpenYet !== null });
        });
      });
    },

    withdraw(owner, calendarId) {
      if (!registry.authorizeOwner(calendarId, owner)) return fail(NOT_YOURS);
      registry.handOver(calendarId, (current) => (current.owner === owner && current.handover?.state === "offered" ? { handover: null } : null));
      return ok(null);
    },

    stateOf(owner, calendarId) {
      const current = registry.handedOver(calendarId);
      if (!current || current.owner !== owner) return fail(NOT_YOURS);
      const { handover } = current;
      if (handover?.state === "refused" || handover?.state === "taken") return ok({ kind: handover.state, at: handover.at });
      return ok(handover?.state === "offered" ? { kind: isOffered(handover, now()) ? "open" : "run out", until: handover.until } : { kind: "none" });
    },

    gaveAway(account, calendarId) {
      const current = registry.handedOver(calendarId);
      return current?.handover?.state === "taken" && current.owner !== account && current.handover.from === ownerHash(account) ? current.handover.at : null;
    },

    async look(code, account) {
      const found = registry.byClaimCode(code);
      if (!found) return { kind: "gone" };
      const { record, handover } = found;
      if (account !== null && hasIt(found, account)) return { kind: "taken", calendarId: record.id };
      if (!isOffered(handover, now())) return { kind: "gone" };
      if (found.owner === account) return { kind: "own", calendarId: record.id };
      const kernel = await dt.resources.find(record.id).catch(() => null);
      return { kind: "offered", calendar: record, turnoverMinutes: Math.round((kernel?.bufferAfter ?? 0) / 60_000), until: handover.until };
    },

    async take(code, account) {
      const calendarId = registry.byClaimCode(code)?.record.id;
      if (calendarId === undefined) return null;
      // In the queue that hours, plans and copies are written in, so none of them is half done.
      return calendarWrites(calendarId, async () => {
        // A store makes its table the first time it is asked. Made within the step below, it would go again when that fails.
        await deps.details.forAccount(account);
        const answer: { refused: string | null; has: boolean } = { refused: null, has: false };
        const taken = registry.handOver(calendarId, (current) => {
          const { record, owner, handover } = current;
          // Asked again, because another press may have been here first.
          if (!handover || !("hash" in handover) || handover.hash !== hashManageKey(code)) return null;
          answer.has = hasIt(current, account);
          if (!isOffered(handover, now())) return null;
          answer.refused = refusal(current, account);
          if (answer.refused !== null) return null;
          deps.details.passOn({
            calendarIds: resourceIdsOf(record),
            from: owner,
            to: account,
            // Paid with their own card, it is a guest's, also when that guest was the owner.
            isTheirs: (id) => deps.purchases.forBooking({ id }) !== undefined,
          });
          return { owner: account, handover: { state: "taken", hash: handover.hash, from: ownerHash(owner), at: now() } };
        });
        if (answer.refused !== null) return fail(answer.refused);
        if (taken) {
          // They don't work any more as it is. This gives back what is held with one now, and keeps them dead should the calendar ever go back.
          await deps.revokePasses(account, calendarId).catch(() => console.error(`the passes of ${calendarId} could not be marked as revoked after it changed hands`));
        }
        return taken || answer.has ? ok({ calendarId }) : null;
      });
    },

    async refuse(code) {
      const calendarId = registry.byClaimCode(code)?.record.id;
      if (calendarId === undefined) return false;
      return calendarWrites(calendarId, async () => {
        const refused = registry.handOver(calendarId, ({ handover }) =>
          isOffered(handover, now()) && handover.hash === hashManageKey(code) ? { handover: { state: "refused", at: now() }, notOpenYet: "prepared" } : null
        );
        if (refused) await shut(refused);
        return refused !== null;
      });
    },
  };
}
