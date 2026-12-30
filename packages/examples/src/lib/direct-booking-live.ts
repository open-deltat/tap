import { bookingDetails } from "./booking-details-live";
import { cancelling } from "./cancelling-live";
import { dtPublic } from "./deltat";
import { createDirectBookings, type DirectBookings } from "./direct-booking";
import { guestMail } from "./guest-mail-live";
import { holdBudget } from "./hold-budget";
import { meetings } from "./meetings";
import { openHolds } from "./open-holds-live";
import { ownerNotifier } from "./owner-notifier";
import { payments } from "./payments-live";
import { publicBaseUrl } from "./public-base-url";
import { publicRegistry } from "./public-registry";

/** Booking for a signed-in person's agent, over the same stores as the site. It keeps nothing itself. */
export const directBookings: DirectBookings = createDirectBookings({
  dt: dtPublic,
  registry: publicRegistry,
  openHolds,
  details: bookingDetails,
  payments,
  meetings,
  cancelling,
  notify: ownerNotifier,
  mail: guestMail,
  holdBudget,
  bookingBase: publicBaseUrl,
  now: Date.now,
});
