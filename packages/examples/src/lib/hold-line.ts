import type { Booking, DeltaT } from "@open-deltat/client";
import { z } from "zod";
import { DEMO_LIMITS, DemoHold, readDemo } from "./demo-limits";

// What one page holds on the demos, over its own connection. Picking something else moves the hold,
// "confirm" makes it the booking, and closing the page gives it back.

export const HOLD_MS = 5 * 60_000;

export const HoldMessage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("hold"),
    /** One id for each place: a table once, three seats at the bar three times. */
    places: z.array(z.string()),
    start: z.number(),
    end: z.number(),
    /** Named by the page for itself, so that what it reads leaves out its own hold (`heldBy`). */
    page: z.string().min(16).max(64).optional(),
    /** Comes back with the answer. */
    ask: z.number().int().optional(),
    database: z.string().max(64).optional(),
  }),
  z.object({ type: z.literal("release") }),
  z.object({ type: z.literal("confirm"), label: z.string().max(DEMO_LIMITS.labelLength).optional(), ask: z.number().int().optional() }),
]);
export type HoldMessage = z.infer<typeof HoldMessage>;

export type HoldAnswer =
  /** For how long and not until when, because the visitor's clock may be wrong. */
  | { readonly type: "held"; readonly forMs: number; readonly ask?: number }
  | { readonly type: "confirmed"; readonly bookings: readonly Booking[]; readonly ask?: number }
  | { readonly type: "error"; readonly message: string; readonly ask?: number };

// On globalThis, so that the pages can ask about what the live connection (server.ts) holds. A hold id
// is all it takes to use the hold, so they never leave the server.
const shared = globalThis as typeof globalThis & { __deltatHeldBy?: Map<string, Set<string>> };
const byPage = (shared.__deltatHeldBy ??= new Map());

/** The ids of the holds a page has, or had until a moment ago. */
export const heldBy = (page: string | undefined): ReadonlySet<string> => (page && byPage.get(page)) || new Set();

export function openHoldLine({
  dt,
  spend,
  send,
  onHeld,
  onBooked,
  now = Date.now,
}: {
  dt: Pick<DeltaT, "holds">;
  /** Throws when the visitor has done enough for now. */
  spend: (count: number) => void;
  send: (answer: HoldAnswer) => void;
  onHeld: () => void;
  onBooked: (bookings: Booking[]) => void;
  now?: () => number;
}) {
  type Held = { readonly id: string; readonly place: string; readonly start: number; readonly end: number; readonly expiresAt: number };
  let held: readonly Held[] = [];
  /** False after a refusal: then `held` is only a part of what was asked for, and that is never booked. */
  let isAll = false;
  let isOpen = true;
  const pages = new Set<string>();
  // One after another: a table moved to another time overlaps itself until the first hold is gone.
  let last: Promise<void> = Promise.resolve();

  async function release(some: readonly Held[] = held): Promise<void> {
    held = held.filter((h) => !some.includes(h));
    // One that ran out is gone already, which is what was wanted.
    await Promise.allSettled(some.map(({ id }) => dt.holds.release(id)));
  }

  /**
   * A second table at the same time is held on top of the first, which is not given up for a moment, not
   * even when somebody else has the second. What is held runs out when it would have anyway.
   */
  async function hold({ places, start, end, page, ask }: Extract<HoldMessage, { type: "hold" }>): Promise<void> {
    isAll = false;
    await release(held.filter((h) => h.start !== start || h.end !== end || h.expiresAt <= now()));
    if (!isOpen) return;
    readDemo(DemoHold, { places, start, end });
    const missing = [...places];
    const dropped = held.filter(({ place }) => {
      const at = missing.indexOf(place);
      if (at >= 0) missing.splice(at, 1);
      return at < 0;
    });
    if (missing.length > 0) {
      spend(missing.length);
      const expiresAt = now() + HOLD_MS;
      const placed = await dt.holds.placeMany(missing.map((resourceId) => ({ resourceId, start, end, expiresAt })));
      held = [...held, ...placed.map(({ id }, i) => ({ id, place: missing[i] ?? "", start, end, expiresAt }))];
    }
    isAll = true;
    await release(dropped);
    if (page) {
      pages.add(page);
      byPage.set(page, new Set([...(byPage.get(page) ?? []), ...held.map((h) => h.id)]));
    }
    onHeld();
    send({ type: "held", forMs: Math.min(...held.map((h) => h.expiresAt)) - now(), ask });
  }

  async function confirm({ label, ask }: Extract<HoldMessage, { type: "confirm" }>): Promise<void> {
    if (!isAll || held.length === 0) throw new Error("Nothing is held for you any more. Pick it again.");
    spend(1);
    const { bookingIds } = await dt.holds.commitMany(held.map((h) => h.id), { label });
    const bookings = held.flatMap(({ place, start, end }, i) => (bookingIds[i] ? [{ id: bookingIds[i], resourceId: place, start, end, label: label ?? null }] : []));
    held = [];
    onBooked(bookings);
    send({ type: "confirmed", bookings, ask });
  }

  const inTurn = (work: () => Promise<void>): Promise<void> => (last = last.then(work));

  return {
    take: (message: HoldMessage): Promise<void> =>
      inTurn(async () => {
        try {
          if (message.type === "hold") await hold(message);
          else if (message.type === "confirm") await confirm(message);
          else await release();
        } catch (err) {
          send({ type: "error", message: err instanceof Error ? err.message : String(err), ask: message.type === "release" ? undefined : message.ask });
        }
      }),
    close: (): Promise<void> => {
      isOpen = false;
      return inTurn(async () => {
        await release();
        for (const page of pages) byPage.delete(page);
      });
    },
  };
}
