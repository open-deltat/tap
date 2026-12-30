import { DAY, STEP, type Hours } from "@/components/search/clock";

// Dragging hours across a day: an end, the whole stretch, or a new stretch from where nobody chose yet.

const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));
const toStep = (minute: number): number => clamp(Math.round(minute / STEP) * STEP, 0, DAY);

export type Grip = "from" | "to" | "whole" | "new";

/** What a finger at `minute` takes hold of. `reach` is how close to an end still counts, in minutes. */
export function gripAt({ from, to }: Hours, minute: number, reach: number): Grip {
  const [toFrom, toTo] = [Math.abs(minute - from), Math.abs(minute - to)];
  if (Math.min(toFrom, toTo) <= reach) return toFrom <= toTo ? "from" : "to";
  return minute > from && minute < to ? "whole" : "new";
}

/** The hours once the finger that took hold at `began` has come to `minute`. Never shorter than one step. */
export function dragged(hours: Hours, grip: Grip, began: number, minute: number): Hours {
  const { from, to } = hours;
  if (grip === "from") return { from: clamp(toStep(from + minute - began), 0, to - STEP), to };
  if (grip === "to") return { from, to: clamp(toStep(to + minute - began), from + STEP, DAY) };
  if (grip === "whole") return movedTo(hours, toStep(from + minute - began));
  const [start, end] = [toStep(Math.min(began, minute)), toStep(Math.max(began, minute))];
  return start === end ? movedTo(hours, start - Math.round((to - from) / 2 / STEP) * STEP) : { from: start, to: end };
}

export function movedTo({ from, to }: Hours, start: number): Hours {
  const first = clamp(start, 0, DAY - (to - from));
  return { from: first, to: first + to - from };
}
