import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { DEFAULT_RULES } from "@open-deltat/examples/lib/booking-rules";
import type { BookableRecord } from "@open-deltat/examples/lib/public-bookables";
import { WeekHoursEditor } from "@open-deltat/examples/components/week-hours-editor";

// Someone looking at a calendar in New York from Tokyo. Both screens mixed the two zones: the page to
// ask for a meeting named the day before the one it was showing, and the owner's month put a booking
// under the wrong date.

// The page brings the site's stores with it, and those open their files on load.
const stores = mkdtempSync(join(tmpdir(), "tap_viewer_zone_"));
for (const store of ["PUBLIC_BOOKABLES", "MEETING_REQUESTS", "BOOKING_PASSES", "BOOKING_DETAILS", "OPEN_HOLDS"]) {
  process.env[`${store}_PATH`] = join(stores, `${store}.json`);
}

const TOKYO_NOON = new Date("2027-11-16T03:00:00Z"); // Tuesday 16 November, 12:00 in Tokyo; Monday 22:00 in New York
const zoneBefore = process.env.TZ;

beforeAll(() => {
  process.env.TZ = "Asia/Tokyo";
  setSystemTime(TOKYO_NOON);
});
afterAll(() => {
  setSystemTime();
  // Set, never deleted: after a delete, older Bun keeps this zone for every later test. UTC is bun test's own.
  process.env.TZ = zoneBefore ?? "UTC";
});

const record: BookableRecord = {
  id: "cal",
  name: "New York",
  slotMinutes: 60,
  timezone: "America/New_York",
  createdAt: 0,
  priceCents: null,
  currency: "EUR",
  week: {},
  requireLoginToBook: false,
  bookingMode: "request",
  rules: DEFAULT_RULES,
  display: "appointments",
  listing: null,
  floor: null,
  partOf: null,
};

test("the booking page marks the calendar's today, not the visitor's", async () => {
  const { AppointmentsBooker } = await import("./booking/appointments-booker");
  const nowhere = () => {};
  const router = { back: nowhere, forward: nowhere, refresh: nowhere, push: nowhere, replace: nowhere, prefetch: nowhere };
  const html = renderToStaticMarkup(
    <AppRouterContext.Provider value={router}>
      <SearchParamsContext.Provider value={new URLSearchParams()}>
        <AppointmentsBooker
          record={record}
          pickedId={null}
          prefill={{ name: "", email: "" }}
          signedIn={false}
          signInOn
          isOwner={false}
          contact={null}
          initialRequests={[]}
          paidIds={[]}
          autoPayCard={null}
          mailOn={false}
        />
      </SearchParamsContext.Provider>
    </AppRouterContext.Provider>
  );
  const today = html.split("<button").find((b) => b.includes("Today, "));
  expect(today).toContain("Monday, November 15th, 2027");
});

test("a booking stands in the month under its date where the calendar is", async () => {
  const { BookingsMonth } = await import("./dashboard/bookings-month");
  const bookings = [
    { id: "late", start: Date.parse("2027-11-15T21:00:00Z"), end: Date.parse("2027-11-15T22:00:00Z"), name: "Late" }, // Mon 16:00 New York, Tue 06:00 Tokyo
    { id: "early", start: Date.parse("2027-11-15T14:00:00Z"), end: Date.parse("2027-11-15T15:00:00Z"), name: "Early" }, // Mon 09:00 New York
  ];
  const html = renderToStaticMarkup(<BookingsMonth bookings={bookings} timezone="America/New_York" onSelectDay={() => {}} />);
  expect(html).toContain("Monday 15 November, 2 bookings");
  expect(html).toContain("Tuesday 16 November, nothing booked");
  expect(html.indexOf("Early")).toBeLessThan(html.indexOf("Late"));
});

test("the hours editor shows an opening time that is not on the half hour", () => {
  const html = renderToStaticMarkup(<WeekHoursEditor week={{ 1: [{ start: "08:15", end: "16:45" }] }} onChange={() => {}} />);
  const selected = html.split("<option").filter((o) => o.includes("selected"));
  expect(selected.map((o) => o.slice(o.indexOf(">") + 1, o.indexOf("<")))).toEqual(["08:15", "16:45"]);
});
