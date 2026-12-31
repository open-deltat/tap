import { dtPublic } from "./deltat";
import { publicRegistry } from "./public-registry";
import { meetingRequests } from "./meeting-requests-live";
import { createMeetingService, type MeetingService } from "./meeting-request-service";
import { guestMail } from "./guest-mail-live";
import { openHolds } from "./open-holds-live";
import { ownerNotifier } from "./owner-notifier";
import { publicBaseUrl } from "./public-base-url";
import { blocks } from "./blocks-live";
import { bookingDetails } from "./booking-details-live";
import { createRateLimiter } from "./rate-limit";
import { LIMITS } from "./site-limits";
import { meetingsUnlessBlocked } from "./while-blocked";

// The one process-wide meeting service, beside the one registry it reads (public-registry.ts): the
// same single-container limit applies. Kept on globalThis for the reason the registry is: a second one
// would not know which requests the first is approving.
const shared = globalThis as typeof globalThis & { __deltatMeetings?: MeetingService };

export const meetings: MeetingService = (shared.__deltatMeetings ??= meetingsUnlessBlocked(blocks, createMeetingService({
  dt: dtPublic,
  registry: publicRegistry,
  store: meetingRequests,
  details: bookingDetails,
  openHolds,
  notify: ownerNotifier,
  mail: guestMail,
  reviewBase: publicBaseUrl,
}), createRateLimiter({ limit: LIMITS.requestsPerHour, windowMs: 3_600_000 })));
