import { createBookingPassService } from "../booking-pass-service";
import { openBookingPassStore } from "../booking-passes";
import { createHandovers, type HandoverDeps } from "../handover-service";
import { createMyCalendars } from "../my-calendars";
import { createRateLimiter } from "../rate-limit";
import { tmpPath } from "./meeting-fixtures";
import { setupPurchases } from "./purchase-fixtures";

/** Who gets the calendar. BEN has "court" and "cinema" and gives them away. */
export const CARLA = "https://issuer.test#carla";
export const DORA = "https://issuer.test#dora";
export const CARLAS_SELLER = "acct_carla";

/** What the payment tests have, with the services that act for an owner and the one that hands calendars over. */
export function setupHandover(odd: Partial<HandoverDeps> = {}) {
  const f = setupPurchases();
  const { dt, registry, details, mail, clock } = f;
  const { payments, purchases, autoPay } = f.server();
  f.state.resources.set("cinema", { id: "cinema", parentId: null, name: "Screen 1", capacity: 1, bufferAfter: null });
  const passes = createBookingPassService({
    dt,
    registry,
    details,
    mail,
    store: openBookingPassStore(tmpPath(`passes_${crypto.randomUUID()}`), { now: () => clock.now }),
    lookups: createRateLimiter({ limit: 1_000, windowMs: 3_600_000 }),
    notify: async () => {},
    now: () => clock.now,
  });
  const calendars = createMyCalendars({
    dt,
    registry,
    details,
    mail,
    payments,
    bookingBase: "https://tap.test",
    revokePasses: passes.revokeAllOn,
    meetings: f.service,
    cancelling: f.cancelling,
    stillTaken: f.stillTaken,
    now: () => clock.now,
  });
  const deps: HandoverDeps = {
    dt,
    registry,
    details,
    purchases,
    noRoomFor: calendars.noRoomFor,
    isImporting: () => false,
    revokePasses: passes.revokeAllOn,
    now: () => clock.now,
    ...odd,
  };
  const handovers = createHandovers(deps);
  const offer = async (calendarId: string, owner: string) => {
    const offered = await handovers.offer(owner, calendarId);
    if (!offered.ok) throw new Error(offered.error);
    return offered.value;
  };
  /** From one owner to the next, all the way through. */
  const give = async (calendarId: string, from: string, to: string) => {
    const { code } = await offer(calendarId, from);
    const taken = await handovers.take(code, to);
    if (!taken?.ok) throw new Error(taken ? taken.error : "the link does not work");
    return code;
  };
  return { ...f, payments, purchases, autoPay, passes, calendars, deps, handovers, offer, give };
}
