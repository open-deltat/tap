import { openBookableRegistry, type BookableRegistry } from "./public-bookables";
import { canonicalPrincipalId } from "./auth-config";

// The one process-wide registry instance. It lives here rather than in `public-bookables.ts` so
// that module stays pure and its tests never touch the deployed registry.
//
// One per PROCESS, not per module graph. The demo's custom server (server.ts, run by Bun) and the
// Next app it hosts (bundled separately) each evaluate this module, so a plain module-level instance
// would exist twice, with every calendar in memory twice. Both graphs share one realm, so the
// instance lives there.
//
// The site runs in one container. Two on the same database see each other's writes (shared-rows.ts),
// but what the services count and lock in memory they do not share, so that is for the seconds of a
// deploy and not for good.
const shared = globalThis as typeof globalThis & { __deltatPublicRegistry?: BookableRegistry };

export const publicRegistry: BookableRegistry = (shared.__deltatPublicRegistry ??= openBookableRegistry(
  process.env.PUBLIC_BOOKABLES_PATH ?? "./data/public-bookables.json",
  { canonicalOwner: (owner) => canonicalPrincipalId(owner) }
));
