import { describe, expect, test } from "bun:test";
import { SearchInput } from "@open-deltat/examples/lib/calendar-search";
import { clockOf } from "./clock";
import { ANYWHERE, cityOf, comingHours, firstTry } from "./first-try";
import { askFrom, readForm, searchHref } from "./search-request";

const HOUR = 3_600_000;
/** Wednesday 7 January 2026, midnight UTC. */
const WED = Date.UTC(2026, 0, 7);
/** The examples are open 11 to 22 by a server in UTC. */
const OPEN = [0, 1, 2].map((d) => ({ start: WED + d * 24 * HOUR + 11 * HOUR, end: WED + d * 24 * HOUR + 22 * HOUR }));
const at = (hour: number, zone: string, open = OPEN) => {
  const { day, from, to } = comingHours(WED + hour * HOUR, zone, open);
  return `${day} ${clockOf(from)} to ${clockOf(to)}`;
};

describe("the search somebody finds in the form", () => {
  test("is near the city their clock is set to, when the search knows it", () => {
    expect(["Europe/Berlin", "America/New_York", "Asia/Kolkata", "UTC", "Etc/GMT+3", ""].map(cityOf)).toEqual(["Berlin", "New York", "Cologne", "Cologne", "Cologne", "Cologne"]);
  });

  test("is the coming hours, by their clock", () => {
    expect(at(12.3, "Europe/Berlin")).toBe("today 14:00 to 18:00");
    expect(at(13, "UTC")).toBe("today 14:00 to 18:00");
  });

  test("is the next day once the evening is late", () => {
    expect(at(20.5, "UTC")).toBe("tomorrow 09:00 to 13:00");
  });

  test("is hours in which something is open, wherever they are", () => {
    // Nine in the morning in New York is two in the afternoon where the examples are.
    expect(at(14, "America/New_York")).toBe("today 10:00 to 14:00");
    // Ten in the evening in Tokyo is only one in the afternoon there, and too late to begin with.
    expect(at(13, "Asia/Tokyo")).toBe("tomorrow 18:00 to 22:00");
    for (const zone of ["Pacific/Auckland", "Asia/Kolkata", "America/Los_Angeles", "Pacific/Kiritimati", "America/St_Johns"]) {
      for (const hour of [0, 5, 11, 17, 23.9]) {
        const now = WED + hour * HOUR;
        const { day, from, to } = comingHours(now, zone, OPEN);
        const local = new Date(new Date(now).toLocaleString("en-US", { timeZone: zone }));
        const start = now + ((day === "tomorrow" ? 1_440 : 0) + from - local.getHours() * 60 - local.getMinutes()) * 60_000;
        const shared = Math.max(...OPEN.map((o) => Math.min(o.end, start + (to - from) * 60_000) - Math.max(o.start, start)));
        expect(shared).toBeGreaterThanOrEqual(2 * HOUR - 60_000);
        expect(start).toBeGreaterThanOrEqual(now - 60_000);
      }
    }
  });

  test("is the next hours where nothing is known to be open", () => {
    expect(at(6, "UTC", [])).toBe("today 08:00 to 12:00");
    expect(at(23, "UTC", [])).toBe("tomorrow 08:00 to 12:00");
  });

  test("is a question the search takes, with and without a browser's help", () => {
    for (const form of [ANYWHERE, firstTry(WED + 9 * HOUR, "Europe/Berlin", OPEN), firstTry(WED + 22 * HOUR, "Asia/Tokyo", OPEN)]) {
      const ask = askFrom(readForm(Object.fromEntries(new URL(searchHref(form), "https://delt.at").searchParams)));
      expect(ask.state).toBe("asked");
      if (ask.state === "asked") expect(SearchInput.safeParse(ask.query).success).toBe(true);
    }
  });
});
