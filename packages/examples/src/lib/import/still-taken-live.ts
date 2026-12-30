import { bookingDetails } from "../booking-details-live";
import { dtPublic } from "../deltat";
import { publicRegistry } from "../public-registry";
import { createStillTaken, type StillTaken } from "./still-taken";

// One per process, on globalThis for the registry's reason (public-registry.ts): its queue is what keeps
// a cancel and an import apart.
const shared = globalThis as typeof globalThis & { __deltatStillTaken?: StillTaken };

export const stillTaken: StillTaken = (shared.__deltatStillTaken ??= createStillTaken({ dt: dtPublic, details: bookingDetails, registry: publicRegistry }));
