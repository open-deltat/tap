// A made-up old calendar, to see what bringing one over looks like before using one's own: two weeks
// of a small hair salon with two chairs, from tomorrow, and a day off. Nobody in it is real.

const DAY_MS = 86_400_000;
const DAYS = 14;
const MINUTES = 60;
const GUESTS = ["Mara L.", "Jonas W.", "Priya S.", "Tom B.", "Elif K.", "Noah F.", "Greta M.", "Luis O."] as const;
const HOURS = [9, 10, 11, 13, 14, 16] as const;
/** Counted from today, on the first weekday from there. */
const DAY_OFF_FROM = 9;

const pad = (n: number) => String(n).padStart(2, "0");
const dateOf = (d: Date) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
const isWeekend = (d: Date) => d.getDay() === 0 || d.getDay() === 6;

/** Without a zone on the times, so they are read as the clock where the visitor is. */
export function exampleIcs(now: Date): string {
  const days = Array.from({ length: DAYS }, (_, i) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + i + 1)).filter((d) => !isWeekend(d));
  const off = days.find((d) => d.getTime() >= now.getTime() + DAY_OFF_FROM * DAY_MS);
  const visits = days.flatMap((d, day) =>
    HOURS.flatMap((hour, i) =>
      // One hour is free on each day, and the second chair is busy every other hour.
      i === day % HOURS.length
        ? []
        : [1, ...((i + day) % 2 === 0 && d !== off ? [2] : [])].map((chair) => [
            `UID:${dateOf(d)}-${hour}-${chair}@example.test`,
            `SUMMARY:Haircut\\, ${GUESTS[(day * 3 + i + chair) % GUESTS.length]}`,
            `RESOURCES:Chair ${chair}`,
            `DTSTART:${dateOf(d)}T${pad(hour)}0000`,
            `DURATION:PT${MINUTES}M`,
          ])
    )
  );
  // Only one chair's: a day that closes both is one entry and yet a booking on each, and the numbers would not add up.
  const dayOff = off ? [[`UID:day-off@example.test`, "SUMMARY:Day off", "RESOURCES:Chair 2", `DTSTART;VALUE=DATE:${dateOf(off)}`, "DURATION:P1D"]] : [];
  const events = [...visits, ...dayOff].flatMap((lines) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"]);
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Example//EN", "X-WR-CALNAME:Example hair salon", ...events, "END:VCALENDAR", ""].join("\r\n");
}

export const exampleFile = (now: Date): File => new File([exampleIcs(now)], "example.ics", { type: "text/calendar" });
