import { expect, test } from "bun:test";
import { openBookingDetailsStore, type BookingDetails } from "../booking-details";
import { openBookingPassStore } from "../booking-passes";
import type { Answer } from "../booking-questions";
import type { BookingRules, CancelRule } from "../booking-rules";
import { openMeetingRequestStore } from "../meeting-requests";
import { openBookableRegistry } from "../public-bookables";
import { openPurchaseStore, type Purchase } from "../purchases";
import { ANNA, MIN, NOW, OWNER, T, tmpPath } from "./meeting-fixtures";

// What the booking rules added to each store, read back by a server that starts again. A field that a
// store forgets shows nowhere else: whoever booked would lose their answers or their time to cancel.
// open-holds.test.ts has the same for holds.

const CANCEL: CancelRule = { kind: "until", hours: 48 };
const ANSWERS: readonly Answer[] = [
  { question: "How many people?", answer: "4" },
  { question: "Any allergies?", answer: "Nuts" },
];
const RULES: BookingRules = {
  mostTogether: 2,
  bookingsPerPerson: 3,
  ahead: { kind: "dates", from: "2036-02-01", to: "2036-03-31" },
  noticeMinutes: 90,
  bookingsPerDay: 8,
  bookingsPerWeek: 30,
  askWithinHours: 12,
  cancel: CANCEL,
  email: "required",
  questions: [{ id: "q_1", kind: "number", label: "How many people?", required: true, min: 1, max: 8 }],
};
const now = () => NOW;
const path = (name: string) => tmpPath(`${name}_${crypto.randomUUID()}`);

test("a calendar's rules, and that its owner approves only what starts soon", () => {
  const at = path("registry");
  openBookableRegistry(at).register({ id: "c", name: "Court", slotMinutes: 60, timezone: "UTC", owner: OWNER, rules: RULES, bookingMode: "soon" });
  expect(openBookableRegistry(at).get("c")).toMatchObject({ rules: RULES, rulesUnread: false, bookingMode: "soon" });
});

test("what a guest answered, and until when they can cancel", async () => {
  const at = path("details");
  const row: BookingDetails = {
    ...{ bookingId: "b", calendarId: "c", account: ANNA, name: "Anna", email: "anna@example.org", note: null },
    ...{ answers: ANSWERS, cancel: CANCEL, source: "web", createdAt: NOW },
  };
  await openBookingDetailsStore(at, { now }).put(row);
  expect(await openBookingDetailsStore(at, { now }).get("b")).toEqual(row);
});

test("the same on a request, until the owner has answered it", () => {
  const at = path("requests");
  const asked = openMeetingRequestStore(at, { now }).create({
    ...{ calendarId: "c", requester: ANNA, contact: { name: "Anna", email: null, emailVerified: false } },
    ...{ start: T, end: T + 30 * MIN, note: null, answers: ANSWERS, cancel: CANCEL },
  });
  expect(openMeetingRequestStore(at, { now }).get(asked.id)).toEqual(asked);
  openMeetingRequestStore(at, { now }).decide(asked.id, { status: "declined", decidedAt: NOW, reason: null });
  expect(openMeetingRequestStore(at, { now }).get(asked.id)).toMatchObject({ answers: [], cancel: CANCEL });
});

test("until when what is held with a pass can be cancelled", () => {
  const at = path("passes");
  const store = openBookingPassStore(at, { now });
  const pass = store.create({ calendarId: "c", createdBy: OWNER, tokenHash: "0".repeat(64), label: null, from: T, to: T + 60 * MIN, uses: 1, lengthsMinutes: [30], expiresAt: T });
  store.addHold(pass.id, { holdId: "h1", start: T, end: T + 30 * MIN, expiresAt: T, placedBy: ANNA, cancel: CANCEL });
  expect(openBookingPassStore(at, { now }).get(pass.id)?.holds).toMatchObject([{ holdId: "h1", cancel: CANCEL }]);
});

test("the same on a payment, whose booking is only made later", () => {
  const at = path("purchases");
  const purchase: Purchase = {
    ...{ id: "h1", calendarId: "c", start: T, end: T + 60 * MIN, more: [], holdExpiresAt: T, account: ANNA, seller: "acct_1", amountCents: 2_000, currency: "EUR" },
    ...{ label: "ref_1", booker: { name: "Anna", email: null, answers: [...ANSWERS] }, cancel: CANCEL },
    ...{ page: { title: "Court", when: "Monday", returnUrl: "https://tap.test" }, createdAt: NOW, state: { kind: "paying", checkout: null } },
  };
  openPurchaseStore(at, { now }).save(purchase);
  expect(openPurchaseStore(at, { now }).get("h1")).toEqual(purchase);
});
