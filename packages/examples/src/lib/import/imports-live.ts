import { canonicalPrincipalId } from "../auth-config";
import { blocks } from "../blocks-live";
import { bookingDetails } from "../booking-details-live";
import { dtPublic } from "../deltat";
import { guestMail } from "../guest-mail-live";
import { meetings } from "../meetings";
import { myCalendars } from "../my-calendars-live";
import { payments } from "../payments-live";
import { publicFetch } from "../public-fetch-live";
import { publicRegistry } from "../public-registry";
import { createRateLimiter } from "../rate-limit";
import { LIMITS } from "../site-limits";
import { importsUnlessBlocked } from "../while-blocked";
import { createImportService, type ImportService } from "./import-service";
import { openImports } from "./imports";
import { stillTaken } from "./still-taken-live";
import { openUnderway } from "./underway";

const path = process.env.IMPORTS_PATH?.trim() || "./data/imports.json";

// One per process, on globalThis for the registry's reason (public-registry.ts).
const shared = globalThis as typeof globalThis & { __deltatImports?: ImportService };

export const imports: ImportService = (shared.__deltatImports ??= importsUnlessBlocked(blocks, createImportService({
  dt: dtPublic,
  registry: publicRegistry,
  details: bookingDetails,
  stillTaken,
  calendars: myCalendars,
  meetings,
  payments,
  mail: guestMail,
  imports: openImports(path, { canonicalOwner: (owner) => canonicalPrincipalId(owner) }),
  underway: openUnderway(`${path}.underway`),
  // Reading a calendar can cost seconds of the one process there is. Correcting the guesses takes a few tries.
  limiter: createRateLimiter({ limit: 120, windowMs: 3_600_000 }),
  perDay: createRateLimiter({ limit: LIMITS.importsPerDay, windowMs: 86_400_000 }),
  fetchPublic: publicFetch,
})));
