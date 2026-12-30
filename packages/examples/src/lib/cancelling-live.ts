import { openCancelling, type Cancelling } from "./cancelling";
import { dtPublic } from "./deltat";

// One per process, shared by server.ts and the Next app it hosts, like the registry
// (public-registry.ts says why).
const shared = globalThis as typeof globalThis & { __deltatCancelling?: Cancelling };

export const cancelling: Cancelling = (shared.__deltatCancelling ??= openCancelling(process.env.CANCELLING_PATH?.trim() || "./data/cancelling.json", { dt: dtPublic }));
