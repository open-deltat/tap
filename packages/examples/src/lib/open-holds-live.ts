import { canonicalPrincipalId } from "./auth-config";
import { openOpenHolds, type OpenHolds } from "./open-holds";

// The one process-wide record of open holds, on the data volume beside the registry. On globalThis for
// the registry's reason (public-registry.ts): two copies would each allow an account its full limit.
const shared = globalThis as typeof globalThis & { __deltatOpenHolds?: OpenHolds };

export const openHolds: OpenHolds = (shared.__deltatOpenHolds ??= openOpenHolds(
  process.env.OPEN_HOLDS_PATH?.trim() || "./data/open-holds.json",
  { canonicalAccount: (account) => canonicalPrincipalId(account) }
));
