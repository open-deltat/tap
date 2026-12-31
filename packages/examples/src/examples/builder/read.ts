"use server";

import { getAvailability } from "../../actions/availability";
import { getMultiResourceBookings } from "../../actions/bookings";
import { getRulesForResource } from "../../actions/rules";
import type { AvailabilitySlot, Booking, Rule } from "../../lib/schemas";
import { aroundDay } from "../../lib/today";
import { ensureBuilderCalendar } from "./seed";
import { DAYS_SHOWN } from "./structure";

export interface BuilderView {
  id: string;
  rules: Rule[];
  free: AvailabilitySlot[];
  booked: Booking[];
}

export async function readDays(id: string): Promise<BuilderView> {
  const { start, end } = aroundDay(Date.now(), DAYS_SHOWN);
  const [rules, free, bookings] = await Promise.all([
    getRulesForResource(id),
    getAvailability(id, start, end),
    getMultiResourceBookings([id], { start, end }),
  ]);
  return { id, rules, free, booked: bookings[id] ?? [] };
}

export async function readBuilder(): Promise<BuilderView> {
  return readDays(await ensureBuilderCalendar());
}
