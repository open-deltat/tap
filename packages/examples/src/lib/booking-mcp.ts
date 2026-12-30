import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { parseInstant } from "@open-deltat/client";
import { z } from "zod";
import * as service from "./bookable-service";
import type { BookingDetailsStore } from "./booking-details";
import type { HoldVerdict } from "./hold-budget";
import { describeSpan } from "./meeting-request-service";
import type { RequestContact } from "./meeting-requests";
import type { BookableRecord } from "./public-bookables";
import { sliceIntoSlots, slotReadStart } from "./slots";

// Booking a calendar that books directly, for agents: what a signed-in person does on /b/<id>, through
// the same service and under the same limits. It is how an assistant that found a place in somebody
// else's search books it, here, at the owner's own server.

export interface BookingToolDeps extends service.HoldDeps {
  readonly details: BookingDetailsStore;
  readonly payments: service.PaidCalendars;
  readonly budget: (caller: { principalId: string }) => HoldVerdict;
  /** Absolute origin for the pages where a person pays or cancels. */
  readonly bookingBase: string;
}

export interface BookingCaller {
  readonly principalId: string;
  readonly contact: () => Promise<RequestContact | null>;
}

export const BOOKING_INSTRUCTIONS =
  "To book a calendar that books directly: find_times, then hold_time, then tell the person the name, time and price that hold_time returned, and book_time once they agree. release_time gives a hold back.";

const MAX_TIMES = 200;
const DAY_MS = 86_400_000;

const ok = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });
const refused = (message: string) => ({ content: [{ type: "text" as const, text: JSON.stringify({ error: "REFUSED", message }) }], isError: true });

const Instant = z.string().describe("RFC 3339 instant with an offset, e.g. 2026-10-02T10:00:00+02:00");
const Calendar = z.string().max(64).describe("The calendar's id: the last part of its booking link");

const terms = (record: BookableRecord) => ({
  written_by_owner: { name: record.name },
  price: record.priceCents ? `${(record.priceCents / 100).toFixed(2)} ${record.currency}` : "free",
  price_cents: record.priceCents ?? 0,
  currency: record.currency,
});

const costsMoreThan = (record: BookableRecord, agreedCents: number) => (record.priceCents ?? 0) > agreedCents;
const priceRose = (record: BookableRecord) =>
  `The price is ${terms(record).price} now, more than the person agreed to. Ask them, then try again with expected_price_cents ${record.priceCents ?? 0}.`;

export function registerBookingTools(server: McpServer, deps: BookingToolDeps, caller: BookingCaller): void {
  const pageOf = (id: string) => `${deps.bookingBase}/b/${id}`;
  const paidHere = (id: string) => `This time is paid by card, which a person does themselves: give them ${pageOf(id)}`;

  server.registerTool(
    "find_times",
    {
      title: "Find free times",
      description: `Use this to see what is free on one calendar that books directly, from a day on. Nothing is held: a time can be gone a moment later. Pass a start from the answer to hold_time. A place with tables or seats has no times of its own: use search_bookable, or open its booking link.`,
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: { calendar_id: Calendar, from: Instant.optional().describe("Defaults to now"), days: z.number().int().min(1).max(14).optional().describe("Defaults to 7") },
    },
    async ({ calendar_id, from, days }) => {
      const record = deps.registry.get(calendar_id);
      if (!record) return refused("That calendar does not exist.");
      if (record.bookingMode === "request") return refused(service.REQUESTS_ONLY);
      if (record.floor) return refused(service.PICK_FROM_PLAN);
      const asked = from === undefined ? null : parseInstant(from);
      if (asked && !asked.ok) return refused(asked.message);
      const start = Math.max(Date.now(), asked?.ms ?? 0);
      const free = await service.listSlots(deps, calendar_id, slotReadStart(start), start + (days ?? 7) * DAY_MS).catch(() => null);
      if (!free) return refused("The free times could not be read just now. Try again.");
      const times = sliceIntoSlots(free, record.slotMinutes * 60_000, start);
      return ok({
        calendar_id,
        ...terms(record),
        slot_minutes: record.slotMinutes,
        timezone: record.timezone,
        free: times.slice(0, MAX_TIMES).map((t) => ({ start: new Date(t.start).toISOString(), when: describeSpan(t.start, t.end, record.timezone) })),
        more: Math.max(0, times.length - MAX_TIMES),
      });
    }
  );

  server.registerTool(
    "hold_time",
    {
      title: "Hold a time",
      description:
        "Use this before you tell anybody they can have a time: it keeps one slot for them for a few minutes. It returns the name and price as the owner has them now. If you found the place in another site's search, that copy can be old or wrong: pass what it said as expected_price_cents, and the hold is refused if the price is higher now. Nothing is booked until book_time.",
      inputSchema: {
        calendar_id: Calendar,
        start: Instant,
        expected_price_cents: z.number().int().min(0).optional().describe("The price the person agreed to, in cents, e.g. 2400"),
      },
    },
    async ({ calendar_id, start, expected_price_cents }) => {
      const at = parseInstant(start);
      if (!at.ok) return refused(at.message);
      const record = deps.registry.get(calendar_id);
      if (!record) return refused("That calendar does not exist.");
      if (expected_price_cents !== undefined && costsMoreThan(record, expected_price_cents)) return refused(priceRose(record));
      if (deps.payments.takesPayment(calendar_id)) return refused(paidHere(calendar_id));
      if (deps.budget({ principalId: caller.principalId }) !== "allowed") return refused("Too many holds just now. Try again later.");
      const end = at.ms + record.slotMinutes * 60_000;
      const held = await service.holdSlot(deps, calendar_id, at.ms, end, caller.principalId);
      if (!held.ok) return refused(held.error);
      return ok({
        hold_id: held.value.holdId,
        held_until: new Date(held.value.expiresAt).toISOString(),
        ...terms(record),
        when: describeSpan(at.ms, end, record.timezone),
        next: "Tell the person this name, time and price. If they agree, call book_time; if not, release_time.",
      });
    }
  );

  server.registerTool(
    "book_time",
    {
      title: "Book the held time",
      description:
        "Use this once the person agreed to the name, time and price from hold_time. It books the time for good, and the owner sees the person's name and email from their sign-in. Never say a time is booked before this has answered.",
      inputSchema: {
        calendar_id: Calendar,
        hold_id: z.string().max(64),
        expected_price_cents: z.number().int().min(0).describe("The price the person agreed to: price_cents from hold_time. If the owner has raised it since, nothing is booked"),
        your_name: z.string().max(60).optional().describe("Only if you are asked for it: who the booking is for"),
      },
    },
    async ({ calendar_id, hold_id, expected_price_cents, your_name }) => {
      const contact = await caller.contact();
      const name = your_name?.trim() || contact?.name;
      if (!name) return refused("Your sign-in gives no name. Ask the person who the booking is for, and pass it as your_name.");
      const record = deps.registry.get(calendar_id);
      if (record && costsMoreThan(record, expected_price_cents)) return refused(priceRose(record));
      const booked = await service.commitHold(deps, calendar_id, hold_id, name, contact?.email ?? null, caller.principalId);
      if (!booked.ok) return refused(booked.error);
      return ok({ booked: true, booking_id: booked.value.bookingId, see_and_cancel: `${deps.bookingBase}/dashboard/bookings` });
    }
  );

  server.registerTool(
    "release_time",
    {
      title: "Give a held time back",
      description: "Use this when the person does not want a time you held, so that others can have it at once.",
      annotations: { idempotentHint: true },
      inputSchema: { calendar_id: Calendar, hold_id: z.string().max(64) },
    },
    async ({ calendar_id, hold_id }) => {
      const hold = deps.openHolds.get(hold_id);
      if (hold && hold.account !== null && hold.account !== caller.principalId) return refused("That hold is not yours.");
      if (hold) await service.releaseHold(deps, calendar_id, hold_id);
      return ok({ released: true });
    }
  );
}
