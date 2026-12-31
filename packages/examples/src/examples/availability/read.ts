import { getAvailability } from "../../actions/availability";
import { HORIZON_DAYS } from "../../actions/schedule-window";
import type { AskedTime } from "../../lib/asked-time";
import type { AvailabilitySlot } from "../../lib/schemas";
import { aroundDay } from "../../lib/today";
import { seedAvailabilityScheduler } from "./seed";
import { DAYS_SHOWN } from "./structure";

export interface AppointmentsView {
  asked: AskedTime | null;
  id: string;
  /** What `open` was read for: every day the calendar shows, and the one asked for. */
  span: AvailabilitySlot;
  open: AvailabilitySlot[];
}

const DAY_MS = 86_400_000;

export async function readAppointments(asked: AskedTime | null): Promise<AppointmentsView> {
  const id = await seedAvailabilityScheduler();
  const now = Date.now();
  const untilAsked = asked ? Math.ceil((asked.at - now) / DAY_MS) + 1 : 0;
  const span = aroundDay(now, Math.max(DAYS_SHOWN, Math.min(untilAsked, HORIZON_DAYS)));
  return { asked, id, span, open: await getAvailability(id, span.start, span.end) };
}
