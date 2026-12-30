import { bookingDetails } from "../booking-details-live";
import { dtPublic } from "../deltat";
import { payments } from "../payments-live";
import { publicRegistry } from "../public-registry";
import { createRateLimiter } from "../rate-limit";
import { createExportService, type ExportService } from "./export-service";

// One per process, on globalThis for the registry's reason (public-registry.ts).
const shared = globalThis as typeof globalThis & { __deltatExports?: ExportService };

export const exports: ExportService = (shared.__deltatExports ??= createExportService({
  dt: dtPublic,
  registry: publicRegistry,
  details: bookingDetails,
  payments,
  // Enough to take twenty calendars one at a time, and again after a mistake.
  limiter: createRateLimiter({ limit: 60, windowMs: 3_600_000 }),
}));
