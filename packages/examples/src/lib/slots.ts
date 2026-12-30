export interface Slot {
  start: number;
  end: number;
}

const DAY_MS = 86_400_000;

/**
 * Where to start reading free time so that its slots fall where the calendar's do. deltat cuts a free
 * span at the edge of the question, and slots are counted from the start of the span: asked from
 * 10:17 on, an opening that began at 9:00 would offer 10:17, 10:47 and so on. A day further back is
 * past the start of any ordinary opening, and midnight keeps a calendar that never closes on the
 * full hour.
 */
export const slotReadStart = (now: number): number => Math.floor(now / DAY_MS) * DAY_MS - DAY_MS;

/** Free spans cut into slot-length starts with `gapMs` between them, dropping any that begin before `notBefore`. */
export function sliceIntoSlots(spans: readonly Slot[], slotMs: number, notBefore: number, gapMs = 0): Slot[] {
  return spans.flatMap((span) => {
    const out: Slot[] = [];
    for (let s = span.start; s + slotMs <= span.end; s += slotMs + gapMs) {
      if (s >= notBefore) out.push({ start: s, end: s + slotMs });
    }
    return out;
  });
}
