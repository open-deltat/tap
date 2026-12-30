import { describeSpan } from "@open-deltat/examples/lib/meeting-request-service";
import { formatMoney } from "@open-deltat/examples/lib/money";
import type { MyBooking } from "@open-deltat/examples/lib/my-bookings";
import type { MyBookingRow } from "@/components/dashboard/my-bookings-list";

/** A booking in the words of the person who made it. */
export const bookingRow = (b: MyBooking): MyBookingRow => ({
  id: b.id,
  calendarId: b.calendarId,
  calendarName: b.calendarName,
  when: describeSpan(b.start, b.end, b.timezone).replaceAll("_", " "),
  started: b.started,
  withPass: b.source === "pass",
  paid: b.paid && formatMoney(b.paid.amountCents, b.paid.currency),
});
