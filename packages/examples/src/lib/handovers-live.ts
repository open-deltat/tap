import { blocks } from "./blocks-live";
import { bookingDetails } from "./booking-details-live";
import { bookingPasses } from "./booking-passes-live";
import { dtPublic } from "./deltat";
import { createHandovers, type Handovers } from "./handover-service";
import { imports } from "./import/imports-live";
import { myCalendars } from "./my-calendars-live";
import { purchases } from "./payments-live";
import { publicRegistry } from "./public-registry";
import { handoversUnlessBlocked } from "./while-blocked";

/** Holds nothing itself, so a second one in the other module graph costs nothing. */
export const handovers: Handovers = handoversUnlessBlocked(blocks, createHandovers({
  dt: dtPublic,
  registry: publicRegistry,
  details: bookingDetails,
  purchases,
  noRoomFor: myCalendars.noRoomFor,
  isImporting: imports.isBusy,
  revokePasses: bookingPasses.revokeAllOn,
}));
