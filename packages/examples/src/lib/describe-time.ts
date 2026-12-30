// Times as people read them, always in the calendar's own zone. Assembled from parts, not `format`: ICU
// versions disagree on the punctuation between them ("Thu 2 Oct" here, "Thu, 2 Oct" there), and this
// text goes to owners and to agents, so it must not vary by machine.

/** "Thu 2 Oct, 10:00 to 10:30 (Europe/Berlin)". */
export function describeSpan(start: number, end: number, timeZone: string): string {
  const from = dayAndTime(start, timeZone);
  return `${from.day}, ${from.time} to ${dayAndTime(end, timeZone).time} (${timeZone})`;
}

/** "Thu 2 Oct, 10:00 (Europe/Berlin)": one instant, for an expiry or a window edge days apart. */
export function describeInstant(ms: number, timeZone: string): string {
  const at = dayAndTime(ms, timeZone);
  return `${at.day}, ${at.time} (${timeZone})`;
}

/** "Thu 2 Oct" and "10:00". */
export function dayAndTime(ms: number, timeZone: string): { day: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(ms);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return { day: `${part("weekday")} ${part("day")} ${part("month")}`, time: `${part("hour")}:${part("minute")}` };
}
