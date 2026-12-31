import type { DeltaT } from "@open-deltat/client";
import type { BookableRecord, BookableRegistry } from "./public-bookables";
import { effectiveStatus, waitingRequests, type MeetingRequest, type MeetingRequestStore, type RequestContact } from "./meeting-requests";
import type { Notifier } from "./notify";
import { requireDisplayText } from "./display-text";
import { NOT_OPEN_YET, isHiddenFrom, ownsAll, type Outcome } from "./bookable-service";
import { NOT_BOOKED_UNSAVED, bookHeld, written } from "./book-held";
import { inTurn, limitRefusal, limitsPassed, openingNow } from "./booking-limits";
import { MAX_NAME_LENGTH, askedOf, booksAtOnceFrom, checkFilled, daysBetween, needsApproval, openingOf, timeRefusal, type Opening } from "./booking-rules";
import { takenAway } from "./closing";
import { cancelForSure } from "./commit-outcome";
import { describeSpan } from "./describe-time";
import { withinShares } from "./fair-share";
import { freeTimeOf } from "./free-time";
import { aboutCalendars, type GuestNotes } from "./guest-mail";
import { covered } from "./offered-times";
import { LIMITS } from "./site-limits";
import type { Slot } from "./slots";
import { opaqueRef, type BookingDetailsStore } from "./booking-details";
import type { OpenHolds } from "./open-holds";

export { dayAndTime, describeInstant, describeSpan } from "./describe-time";

// Asking for a meeting on a calendar whose owner approves each one, and the owner's answer. The web
// actions and the hosted MCP endpoint are thin edges over this, so both enforce the same rules.
//
// The commitment ladder (PRINCIPLES.md §6) decides the shape. Asking is information: nothing is held,
// so a request cannot squat on the owner's week while they sleep on it. Approving is the commitment:
// the time is held and booked in one step, and if someone else took it meanwhile the approval says
// so and books nothing, never a substitute. If the commit's reply is lost, commit-outcome.ts settles
// what happened; when nothing can, the request becomes `unconfirmed` rather than approvable again.

export interface MeetingDeps {
  dt: DeltaT;
  registry: BookableRegistry;
  store: MeetingRequestStore;
  /** Who booked, kept app-side: the kernel booking carries only an opaque label. */
  details: BookingDetailsStore;
  /** What is about to be booked counts against a calendar's limits. */
  openHolds: Pick<OpenHolds, "on" | "by">;
  notify: Notifier;
  /** Tells the person who asked that they are booked. */
  mail: GuestNotes;
  /** Absolute base for the review link in the owner's notification, e.g. https://delt.at. */
  reviewBase?: string | null;
  now?: () => number;
}

/** A request covers one to this many consecutive slots of the calendar's slot length. */
export const MAX_SLOTS_PER_REQUEST = 4;
/** Requests one person may have waiting on one calendar, and across all of them. */
export const MAX_PENDING_PER_CALENDAR = LIMITS.requestsPerCalendar;
export const MAX_PENDING_PER_REQUESTER = LIMITS.requestsPerPerson;

const NOT_COUNTED = "That could not be checked just now. Try again.";
const MAX_NOTE_LENGTH = 500;
const MAX_REASON_LENGTH = 200;
/** Approval holds and commits back to back; the hold only has to outlive that one round trip. */
const APPROVAL_HOLD_MS = 60_000;

const fail = <T>(error: string): Outcome<T> => ({ ok: false, error });
const ok = <T>(value: T): Outcome<T> => ({ ok: true, value });

function text(raw: string, field: string, maxLength: number): Outcome<string> {
  try {
    return ok(requireDisplayText(raw, { field, maxLength }));
  } catch (err) {
    return fail(err instanceof Error ? err.message : `That ${field} will not work.`);
  }
}

function optionalText(raw: string | null | undefined, field: string, maxLength: number): Outcome<string | null> {
  if (raw === null || raw === undefined || raw.trim() === "") return ok(null);
  return text(raw, field, maxLength);
}

function validateSpan(record: BookableRecord, start: number, end: number, now: number): Outcome<null> {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return fail("That is not a valid span of time.");
  const slotMs = record.slotMinutes * 60_000;
  const slots = (end - start) / slotMs;
  if (!Number.isInteger(slots) || slots < 1 || slots > MAX_SLOTS_PER_REQUEST) {
    return fail(`Ask for ${record.slotMinutes} minutes, or a multiple of it up to ${MAX_SLOTS_PER_REQUEST} slots.`);
  }
  if (start <= now) return fail("That time has already started. Pick a time in the future.");
  return ok(null);
}

/** `spans` cut to the times that can be asked for: inside the opening, not on a full day, and not later than what books at once. */
function toAskFor(spans: readonly Slot[], { from, until, full }: Opening, { rules, bookingMode, timezone }: BookableRecord, now: number): Slot[] {
  const last = Math.min(until, booksAtOnceFrom({ rules, bookingMode }, now));
  const cut = spans.map(({ start, end }) => ({ start: Math.max(start, from), end: Math.min(end, last) }));
  return full
    .map((day) => daysBetween(day, day, timezone))
    .reduce((left, day) => left.flatMap(({ start, end }) => [{ start, end: Math.min(end, day.start) }, { start: Math.max(start, day.end), end }]), cut)
    .filter(({ start, end }) => end > start);
}

/** A request the owner just approved, with where that goes past their own limits. Empty when it does not. */
export type Approved = MeetingRequest & { readonly overLimits: readonly string[] };

export interface MeetingService {
  /** Free windows that `account` can ask for on a calendar that takes requests, as far as its rules go. */
  freeTimes(input: { calendarId: string; start: number; end: number; account: string }): Promise<Outcome<{ record: BookableRecord; slots: Slot[] }>>;
  /** Asked for a time that is already asked for, it is the same request with what the person tells now. */
  request(input: {
    calendarId: string;
    requester: string;
    contact: RequestContact;
    start: number;
    end: number;
    note?: string | null;
    /** What they answered to the owner's questions, by the question's id, unchecked. */
    answers?: unknown;
  }): Promise<Outcome<MeetingRequest>>;
  /** Every request a principal made, newest first. */
  mine(requester: string): MeetingRequest[];
  withdraw(input: { requestId: string; requester: string }): Outcome<MeetingRequest>;
  /** The owner's inbox for one calendar, newest first. */
  forOwner(input: { calendarId: string; owner: string }): Outcome<MeetingRequest[]>;
  /** Books it, also past the owner's own limits: it is their calendar. */
  approve(input: { requestId: string; owner: string }): Promise<Outcome<Approved>>;
  decline(input: { requestId: string; owner: string; reason?: string | null }): Outcome<MeetingRequest>;
  /** The booking an approval made was cancelled, so the request no longer reads as booked. */
  bookingCancelled(bookingId: string): void;
  /** Put a request by somebody made up on the owner's own example. Null when it is not one. */
  madeUp(input: { calendarId: string; owner: string; name: string; note: string; start: number; end: number }): MeetingRequest | null;
  /** Remove every request on a calendar that goes without a trace. */
  forgetCalendar(calendarId: string): void;
}

export function createMeetingService(deps: MeetingDeps): MeetingService {
  const now = () => deps.now?.() ?? Date.now();
  // One process, as the store is: an approval in flight is locked here so a double-click cannot
  // book twice, or book and then mark the same request unavailable.
  const approving = new Set<string>();

  /** The request if it is on a calendar this principal owns. One message either way: no probing. */
  const owned = (requestId: string, owner: string) => {
    const request = deps.store.get(requestId);
    const record = request && deps.registry.authorizeOwner(request.calendarId, owner);
    return request && record ? { request, record } : null;
  };

  const counting = { dt: deps.dt, registry: deps.registry, details: deps.details, openHolds: deps.openHolds, requests: deps.store };

  return {
    async freeTimes({ calendarId, start, end, account }) {
      const at = now();
      const record = deps.registry.get(calendarId);
      if (!record || record.notOpenYet || isHiddenFrom(deps.registry, record, account) || record.bookingMode === "instant") {
        return fail("No such calendar, or it does not take meeting requests.");
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return fail("That is not a valid window.");
      const opening = await openingNow(deps.dt, record, ownsAll(deps.registry, [calendarId], account), at, { start, end });
      const span = { start: Math.max(start, opening.from), end: Math.min(end, opening.until) };
      if (span.end <= span.start) return ok({ record, slots: [] });
      return ok({ record, slots: toAskFor((await freeTimeOf(deps.dt, calendarId, span, at)).spans, opening, record, at) });
    },

    async request(input) {
      const at = now();
      const record = deps.registry.get(input.calendarId);
      if (!record || isHiddenFrom(deps.registry, record, input.requester)) return fail("That calendar does not exist.");
      if (record.bookingMode === "instant") {
        return fail("This calendar books directly: pick a time on its page instead of sending a request.");
      }
      if (record.notOpenYet) return fail(NOT_OPEN_YET);
      const span = validateSpan(record, input.start, input.end, at);
      if (!span.ok) return span;
      const isOwner = ownsAll(deps.registry, [record.id], input.requester);
      const notThen = timeRefusal(record, openingOf(record, isOwner, at), input.start, at);
      if (notThen) return notThen;
      if (!needsApproval(record, input.start, at)) {
        return fail("The owner only approves what starts soon. This time is booked at once: pick it on the calendar's page, or hold it and book it.");
      }
      // Cut, because it mostly comes from the identity provider, where whoever asks cannot shorten it.
      const filled = { name: input.contact.name.slice(0, MAX_NAME_LENGTH), email: input.contact.email, answers: input.answers };
      const told = checkFilled(askedOf(record.rules, isOwner), filled);
      if (!told.ok) return told;
      const { name, email, answers } = told.value;
      const note = optionalText(input.note, "note", MAX_NOTE_LENGTH);
      if (!note.ok) return note;

      const contact = { name, email, emailVerified: email !== null && input.contact.emailVerified };
      const said = { contact, note: note.value, answers, cancel: record.rules.cancel };

      const waiting = () => waitingRequests(deps.store, input.requester, at);
      const here = () => waiting().filter((r) => r.calendarId === input.calendarId);
      // Agents retry, and people correct themselves. Asking again for the same time stays one request, and
      // the owner reads what was said last. Not while they approve it: they book what they have read.
      const again = (): Outcome<MeetingRequest> | null => {
        const before = here().find((r) => r.start === input.start && r.end === input.end);
        if (!before) return null;
        if (approving.has(before.id)) return fail("The owner is approving your request for this time right now, so it stays as it is.");
        const retold = written("A request told again", () => deps.store.retell(before.id, said));
        if (retold === "not_written") return fail("This site cannot save requests right now, so yours stays as it was. Try again in a few minutes.");
        return retold ? ok(retold) : null;
      };
      const before = again();
      if (before) return before;

      // Free now. Nothing is held, so approval checks again and is the real guard.
      const free = await freeTimeOf(deps.dt, input.calendarId, { start: input.start, end: input.end }, at);
      if (!covered(free.spans, input)) return fail("That time is not free. Pick another.");

      const created = await inTurn(record.id, async (): Promise<Outcome<{ request: MeetingRequest; isNew: boolean }>> => {
        const wanted = { account: input.requester, start: input.start, end: input.end, more: [] };
        const refused = isOwner ? null : await limitRefusal(counting, record, wanted, at).catch(() => fail<never>(NOT_COUNTED));
        // Asked twice at once: the second is the first, and is not refused because of it.
        const already = again();
        if (already) return already.ok ? ok({ request: already.value, isNew: false }) : already;
        if (refused) return refused;
        const create = (): Outcome<{ request: MeetingRequest; isNew: boolean }> => {
          if (here().length >= MAX_PENDING_PER_CALENDAR) {
            return fail(`You already have ${MAX_PENDING_PER_CALENDAR} requests waiting on this calendar. Wait for an answer, or withdraw one.`);
          }
          if (waiting().length >= MAX_PENDING_PER_REQUESTER) {
            return fail(`You already have ${MAX_PENDING_PER_REQUESTER} requests waiting. Wait for an answer, or withdraw one.`);
          }
          try {
            const request = deps.store.create({
              calendarId: input.calendarId,
              requester: input.requester,
              start: input.start,
              end: input.end,
              ...said,
            });
            return ok({ request, isNew: true });
          } catch (err) {
            return fail(err instanceof Error ? err.message : "The request could not be stored.");
          }
        };
        const made = await withinShares(counting, record, isOwner ? null : input.requester, at, create).catch(() => fail<never>(NOT_COUNTED));
        return made.ok ? made.value : made;
      });
      if (!created.ok) return created;

      const { request } = created.value;
      if (!created.value.isNew) return ok(request);
      const who = request.contact.email
        ? `${request.contact.name} <${request.contact.email}>${request.contact.emailVerified ? "" : " (email unverified)"}`
        : request.contact.name;
      const review = deps.reviewBase ? ` Review: ${deps.reviewBase}/dashboard/c/${record.id}` : "";
      await deps.notify({
        kind: "meeting_request",
        text: `Meeting request on "${record.name}": ${who} asks for ${describeSpan(request.start, request.end, record.timezone)}.${request.note ? ` Note: ${request.note}` : ""}${review}`,
        calendarId: record.id,
        requestId: request.id,
      });
      return ok(request);
    },

    mine(requester) {
      return deps.store.listForRequester(requester);
    },

    bookingCancelled(bookingId) {
      deps.store.bookingCancelled(bookingId);
    },

    madeUp({ calendarId, owner, name, note, start, end }) {
      if (!deps.registry.authorizeOwner(calendarId, owner)?.example) return null;
      const contact = { name, email: null, emailVerified: false };
      return deps.store.create({ calendarId, requester: `example#${name}`, contact, start, end, note });
    },

    forgetCalendar(calendarId) {
      deps.store.forgetCalendar(calendarId);
    },

    withdraw({ requestId, requester }) {
      const request = deps.store.get(requestId);
      if (!request || request.requester !== requester) return fail("No such request of yours.");
      const status = effectiveStatus(request, now());
      if (status !== "pending") return fail(`That request is already ${status}.`);
      if (approving.has(requestId)) return fail("The owner is approving that request right now.");
      const withdrawn = deps.store.decide(requestId, { status: "withdrawn", decidedAt: now() });
      return withdrawn ? ok(withdrawn) : fail("That request was decided a moment ago.");
    },

    forOwner({ calendarId, owner }) {
      if (!deps.registry.authorizeOwner(calendarId, owner)) return fail("You do not own this calendar.");
      return ok(deps.store.listForCalendar(calendarId));
    },

    async approve({ requestId, owner }) {
      const found = owned(requestId, owner);
      if (!found) return fail("No such request on a calendar you own.");
      const { request, record } = found;
      // Asked for before the owner drew a plan. Booking the calendar itself would close every table.
      if (record.floor) return fail("This calendar has a floor plan now, so people book a table or seat. Decline the request and send its booking link instead.");
      const status = effectiveStatus(request, now());
      if (status !== "pending") return fail(`That request is already ${status}.`);
      if (approving.has(requestId)) return fail("That request is already being approved.");

      approving.add(requestId);
      const label = opaqueRef();
      const { calendarId, start, end } = request;
      const { email } = request.contact;
      const message = deps.mail.begin({
        ...{ kind: "booked", label, start, end, ...aboutCalendars(deps.registry, [calendarId]) },
        guest: email === null ? null : { email, account: request.requester, refunded: false },
        owner: null,
      });
      const book = async (): Promise<Outcome<Approved>> => {
        const wanted = { account: request.requester, start, end, more: [] };
        const overLimits = ownsAll(deps.registry, [calendarId], request.requester)
          ? []
          : await limitsPassed(counting, record, wanted, request.contact.name, now()).catch(() => []);
        const hold = await deps.dt.holds
          .place({ resourceId: request.calendarId, start: request.start, end: request.end, expiresAt: now() + APPROVAL_HOLD_MS })
          .catch(() => null);
        if (!hold) {
          deps.store.decide(requestId, { status: "unavailable", decidedAt: now() });
          return fail("That time was taken after the request came in, so nothing was booked. The request now shows as unavailable.");
        }
        if (await takenAway(deps, [request.calendarId], request)) {
          await deps.dt.holds.release(hold.id).catch(() => {});
          return fail("This calendar is being changed right now, so nothing was booked. The request is still pending; look again in a moment.");
        }
        const { note, answers, cancel } = request;
        const who = { account: request.requester, name: request.contact.name, email, note, answers, cancel, source: "meeting_request", createdAt: now() } as const;
        const outcome = await bookHeld(deps, { resourceId: calendarId, holdId: hold.id, start, end, label }, who);
        if (outcome.kind === "not_written") {
          await deps.dt.holds.release(hold.id).catch(() => {});
          return outcome.refusal;
        }
        if (outcome.kind === "unknown") {
          // It may have booked. Pending would invite a second approval and a second booking.
          deps.store.decide(requestId, { status: "unconfirmed", decidedAt: now() });
          return fail(
            "We could not confirm whether the booking went through. Check your calendar: it may be booked. The request now shows as unconfirmed and cannot be approved again."
          );
        }
        // Not booked: the kernel refused because the hold was gone, or the unclear path released it.
        if (outcome.kind === "not_booked") return fail("Booking it failed. The request is still pending; try again.");
        const { bookingId } = outcome;
        const approved = written("An approval", () => deps.store.decide(requestId, { status: "approved", decidedAt: now(), bookingId }));
        if (approved && approved !== "not_written") return ok({ ...approved, overLimits });
        // Withdrawn meanwhile, or the disk is full: the booking must not outlive the request it came from.
        if (!(await cancelForSure(deps.dt, { id: bookingId, resourceId: calendarId }))) {
          return fail("The approval could not be completed, and the time may still be booked. Look at your calendar, and cancel it there.");
        }
        await deps.details.erase({ bookingId }).catch(() => 0);
        return approved === "not_written" ? NOT_BOOKED_UNSAVED : fail("The request was withdrawn just now, so nothing was booked.");
      };
      try {
        // In the calendar's turn, because between the booking and "approved" it counts twice for the
        // person who asked: as a waiting request and as a booking.
        return await inTurn(calendarId, book);
      } finally {
        approving.delete(requestId);
        message.done();
      }
    },

    decline({ requestId, owner, reason }) {
      const found = owned(requestId, owner);
      if (!found) return fail("No such request on a calendar you own.");
      const status = effectiveStatus(found.request, now());
      if (status !== "pending") return fail(`That request is already ${status}.`);
      if (approving.has(requestId)) return fail("That request is being approved right now.");
      const why = optionalText(reason, "reason", MAX_REASON_LENGTH);
      if (!why.ok) return why;
      const declined = deps.store.decide(requestId, { status: "declined", decidedAt: now(), reason: why.value });
      return declined ? ok(declined) : fail("That request was decided a moment ago.");
    },
  };
}
