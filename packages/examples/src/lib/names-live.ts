import { statSync } from "node:fs";
import { createAccountNames } from "./account-names";
import { authConfig, canonicalPrincipalId } from "./auth-config";
import { bookingDetails } from "./booking-details-live";
import { cancelling } from "./cancelling-live";
import { dtPublic } from "./deltat";
import { createFarBookings, type FarBookings } from "./far-booking";
import { createGuestDesk } from "./guest-desk";
import { guestMail } from "./guest-mail-live";
import { createHoldBudget, holdBudget } from "./hold-budget";
import { meetings } from "./meetings";
import { nameAddress } from "./name-address";
import { createNameHub, type NameHub } from "./name-hub";
import { startNameLink, type NameLink } from "./name-link";
import { NOTHING_OFFLINE, openNameRegistry, readOffline, type Offline } from "./name-registry";
import { givesNames, namesAt, namesPath, offlinePath, wantedName } from "./name-settings";
import { openHolds } from "./open-holds-live";
import { ownSite } from "./own-site";
import { ownerNotifier } from "./owner-notifier";
import { payments } from "./payments-live";
import { publicBaseUrl } from "./public-base-url";
import { publicRegistry } from "./public-registry";
import { createRateLimiter } from "./rate-limit";
import { signingKey } from "./signing-key-live";

// Both ends of the names (name-hub.ts, name-link.ts) as this process has them: delt.at gives names out,
// a site somebody runs themselves can have one. On globalThis for the registry's reason
// (public-registry.ts): server.ts holds the connections, and the pages ask over them.

const shared = globalThis as typeof globalThis & { __deltatNameHub?: NameHub; __deltatFarBookings?: FarBookings; __deltatNameLink?: NameLink };

/** scripts/names.ts writes this file while the site runs, so it is read again whenever it has changed. */
function offlineNames(path: string): () => Offline {
  const last: { stamp: string; offline: Offline } = { stamp: "", offline: NOTHING_OFFLINE };
  return () => {
    const file = statSync(path, { throwIfNoEntry: false });
    const stamp = file ? `${file.ino} ${file.mtimeMs} ${file.size}` : "none";
    if (stamp === last.stamp) return last.offline;
    try {
      Object.assign(last, { stamp, offline: readOffline(path) });
    } catch (err) {
      // What was offline stays offline.
      last.stamp = stamp;
      console.error("the names taken offline could not be read:", err instanceof Error ? err.message : "unknown error");
    }
    return last.offline;
  };
}

/** Null where names are not given out: not turned on, on a site somebody runs themselves, and without an address or a sign-in. */
export function nameHub(): NameHub | null {
  if (!givesNames() || ownSite() || !publicBaseUrl || !authConfig()) return null;
  return (shared.__deltatNameHub ??= createNameHub({
    names: openNameRegistry({ path: namesPath(), offline: offlineNames(offlinePath()), canonicalAccount: canonicalPrincipalId }),
    at: publicBaseUrl,
    addressOf: nameAddress,
  }));
}

export const farBookings: FarBookings = (shared.__deltatFarBookings ??= createFarBookings({
  hub: nameHub,
  budget: holdBudget,
  reads: createRateLimiter({ limit: 300, windowMs: 60_000 }),
}));

export const accountNames = createAccountNames({ given: nameHub, registry: publicRegistry });

/** Called once by server.ts. Without DELTAT_NAME this site has no name and calls nobody. */
export async function startName(): Promise<void> {
  const [name, site] = [wantedName(), namesAt()];
  if (!name || !ownSite() || shared.__deltatNameLink) return;
  const desk = createGuestDesk({
    ...{ dt: dtPublic, registry: publicRegistry, details: bookingDetails, openHolds, payments, meetings, cancelling, mail: guestMail },
    notify: ownerNotifier,
    now: Date.now,
    siteName: () => ownSite()?.name ?? name,
    from: site,
    // An account at delt.at takes a real email address, unlike one on a site that signs people in by itself.
    budget: createHoldBudget({ anybodySignsUp: () => false }),
  });
  // The pages read how it stands with it in own-name.ts.
  shared.__deltatNameLink = startNameLink({ site, name, key: await signingKey(), answer: desk.answer });
}
