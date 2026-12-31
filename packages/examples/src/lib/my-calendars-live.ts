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
import { createOnce } from "./create-once";
import { createMyCalendars, type MyCalendarsService } from "./my-calendars";
import { payments } from "./payments-live";
import { blocks } from "./blocks-live";
import { calendarsUnlessBlocked } from "./while-blocked";

type Create = MyCalendarsService["create"];
const newOnce = () => createOnce<Awaited<ReturnType<Create>>>();

// The one process-wide calendar service for the hosted MCP and the form on /new, beside the registry
// it writes. Kept on globalThis like the registry: the per-owner cap counts creates in flight in
// memory, and a second module graph with its own count would let a burst of creates past the cap.
const shared = globalThis as typeof globalThis & { __deltatMyCalendars?: MyCalendarsService; __deltatCreateOnce?: ReturnType<typeof newOnce> };

const once = (shared.__deltatCreateOnce ??= newOnce());

export const myCalendars: MyCalendarsService = (shared.__deltatMyCalendars ??= calendarsUnlessBlocked(blocks, createMyCalendars({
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
})));

/** Create for somebody who may press twice: the same calendar under the same `press` is made once. */
export const createCalendarOnce = (owner: string, press: string, input: Parameters<Create>[1]) =>
  once(JSON.stringify([owner, press, input]), () => myCalendars.create(owner, input));
