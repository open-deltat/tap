import { maySetUpCalendars } from "./accounts-live";
import { dtPublic } from "./deltat";
import { publicRegistry } from "./public-registry";
import { guestsComeTo } from "./own-name";
import { bookingDetails } from "./booking-details-live";
import { bookingPasses } from "./booking-passes-live";
import { cancelling } from "./cancelling-live";
import { guestMail } from "./guest-mail-live";
import { stillTaken } from "./import/still-taken-live";
import { meetings } from "./meetings";
import { createMyCalendars, type MyCalendarsService } from "./my-calendars";
import { payments } from "./payments-live";

// The one process-wide calendar service for the hosted MCP, beside the registry it writes. Kept on
// globalThis like the registry: the per-owner cap counts creates in flight in memory, and a second
// module graph with its own count would let a burst of creates past the cap.
const shared = globalThis as typeof globalThis & { __deltatMyCalendars?: MyCalendarsService };

export const myCalendars: MyCalendarsService = (shared.__deltatMyCalendars ??= createMyCalendars({
  dt: dtPublic,
  registry: publicRegistry,
  // Asked each time, because a site can get its name, or another one, while it runs.
  get bookingBase() {
    return guestsComeTo();
  },
  revokePasses: (owner, calendarId) => bookingPasses.revokeAllOn(owner, calendarId),
  payments,
  meetings,
  cancelling,
  stillTaken,
  details: bookingDetails,
  mail: guestMail,
  mayCreate: maySetUpCalendars,
}));
