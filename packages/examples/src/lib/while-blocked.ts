import type { BookingPassService } from "./booking-pass-service";
import type { Blocks } from "./blocks";
import type { Handovers } from "./handover-service";
import type { ImportService } from "./import/import-service";
import type { MeetingService } from "./meeting-request-service";
import type { MyCalendarsService } from "./my-calendars";
import type { RateLimiter } from "./rate-limit";

// What an account cannot do while it is blocked (blocks.ts), all of it but holding and booking a time,
// which hold-budget.ts asks about. The site and assistants use the same services, so this holds for both.
//
// Everything that is not named here goes on working: seeing and cancelling bookings, looking after the
// calendars one has, answering guests, and taking one's data along.

type Refused = { readonly ok: false; readonly error: string };

/** `work`, unless this account is blocked. */
const unless = async <T>(blocks: Blocks, account: string, work: () => T | Promise<T>): Promise<T | Refused> => {
  const error = blocks.why({ kind: "account", id: account });
  return error === null ? work() : { ok: false, error };
};

export const calendarsUnlessBlocked = (blocks: Blocks, calendars: MyCalendarsService): MyCalendarsService => ({
  ...calendars,
  create: (owner, ...rest) => unless(blocks, owner, () => calendars.create(owner, ...rest)),
  // Asked in the very step in which somebody takes a calendar over.
  noRoomFor: (owner) => blocks.why({ kind: "account", id: owner }) ?? calendars.noRoomFor(owner),
});

export const handoversUnlessBlocked = (blocks: Blocks, handovers: Handovers): Handovers => ({
  ...handovers,
  offer: (owner, calendarId) => unless(blocks, owner, () => handovers.offer(owner, calendarId)),
  take: (code, account) => unless(blocks, account, () => handovers.take(code, account)),
});

export const importsUnlessBlocked = (blocks: Blocks, imports: ImportService): ImportService => ({
  ...imports,
  preview: (owner, input) => unless(blocks, owner, () => imports.preview(owner, input)),
  create: (owner, ...rest) => unless(blocks, owner, () => imports.create(owner, ...rest)),
});

export const passesUnlessBlocked = (blocks: Blocks, passes: BookingPassService): BookingPassService => ({
  ...passes,
  hold: (input) => unless(blocks, input.caller, () => passes.hold(input)),
  book: (input) => unless(blocks, input.caller, () => passes.book(input)),
});

/** `perHour`: each request is a message to an owner. */
export const meetingsUnlessBlocked = (blocks: Blocks, meetings: MeetingService, perHour: RateLimiter): MeetingService => ({
  ...meetings,
  request: (input) =>
    unless(blocks, input.requester, () => {
      const gate = perHour.check(input.requester);
      if (gate.allowed) return meetings.request(input);
      const error = blocks.tooFast({ kind: "account", id: input.requester });
      // The block takes the place of waiting for the hour to end.
      if (error !== null) perHour.forgive(input.requester, Infinity);
      return { ok: false, error: error ?? `Too many at once. Try again in ${Math.max(1, Math.ceil(gate.retryAfterMs / 60_000))} minutes.` };
    }),
});
