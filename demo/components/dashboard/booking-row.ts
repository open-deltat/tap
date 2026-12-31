import { cancelInWords } from "@open-deltat/examples/lib/booking-rules";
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
  canCancel: b.canCancel,
  cancelRule: b.cancel.kind === "always" ? null : cancelInWords(b.cancel, b.paid !== null),
  answers: b.answers,
  withPass: b.source === "pass",
  paid: b.paid && formatMoney(b.paid.amountCents, b.paid.currency),
  example: b.example,
});
