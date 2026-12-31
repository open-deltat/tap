import { createHash } from "node:crypto";
import { z } from "zod";
import type { BookableRecord } from "./public-bookables";

// Handing a calendar to somebody else: its owner makes a link, and whoever opens it and takes the
// calendar is its owner from then on. How far that has got is one field of the calendar's own row, so
// the write that uses the link up is the write that changes the owner. handover-service.ts does it.

/** Long enough for a letter and for somebody who is away for a week. A new link costs its owner one press. */
export const CLAIM_DAYS = 14;

/** `hash` is of the code in the link, which is kept nowhere. */
export const Handover = z.discriminatedUnion("state", [
  z.object({ state: z.literal("offered"), hash: z.string(), until: z.number() }),
  /** Whoever had the link said that it is not theirs. */
  z.object({ state: z.literal("refused"), at: z.number() }),
  /** The code still answers whoever took it, whose browser may have lost the answer. `from` is a hash of the owner before. */
  z.object({ state: z.literal("taken"), hash: z.string(), from: z.string(), at: z.number() }),
]);
export type Handover = Readonly<z.infer<typeof Handover>>;

/** A calendar as somebody handing it over finds it. */
export interface HandedOver {
  readonly record: BookableRecord;
  readonly owner: string;
  readonly handover: Handover | null;
}

/** What one step changes. A new owner takes every key to the calendar from the one before. */
export interface HandoverStep {
  readonly handover: Handover | null;
  readonly owner?: string;
  readonly notOpenYet?: "prepared";
}

export const isOffered = (handover: Handover | null, now: number): handover is Extract<Handover, { state: "offered" }> => handover?.state === "offered" && now < handover.until;

/** Why its owner cannot open a calendar that was made for somebody else, or null. */
export function whyStillClosed(handover: Handover | null, now: number): string | null {
  if (isOffered(handover, now)) return "A link to take this calendar over is still open. Withdraw it first, then open the calendar for bookings.";
  if (handover?.state === "refused") return "Whoever you made this calendar for asked for it to be removed. Delete it, or make a link for somebody else.";
  return null;
}

export const ownerHash = (owner: string): string => createHash("sha256").update(owner).digest("hex");
