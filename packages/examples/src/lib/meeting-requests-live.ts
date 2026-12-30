import { canonicalPrincipalId } from "./auth-config";
import { openMeetingRequestStore, type MeetingRequestStore } from "./meeting-requests";

// The one process-wide file of meeting requests, on the data volume beside the registry. On globalThis
// for the registry's reason (public-registry.ts): two copies would overwrite each other on every flush.
const shared = globalThis as typeof globalThis & { __deltatMeetingRequests?: MeetingRequestStore };

export const meetingRequests: MeetingRequestStore = (shared.__deltatMeetingRequests ??= openMeetingRequestStore(
  process.env.MEETING_REQUESTS_PATH ?? "./data/meeting-requests.json",
  { canonicalRequester: (id) => canonicalPrincipalId(id) }
));
