"use server";

import { getCombinedAvailability, getMultiResourceAvailability } from "../../actions/availability";
import type { AvailabilitySlot } from "../../lib/schemas";
import { aroundDay } from "../../lib/today";
import { ensureMeetFriends } from "./seed";
import { DAYS_SHOWN } from "./structure";

export interface MeetView {
  ids: string[];
  /** Each friend's free windows, in the order of `ids`. */
  perFriend: AvailabilitySlot[][];
  /** Every window all of them are free at once. */
  shared: AvailabilitySlot[];
}

export async function readFreeTime(ids: string[]): Promise<MeetView> {
  const { start, end } = aroundDay(Date.now(), DAYS_SHOWN);
  const [free, shared] = await Promise.all([
    getMultiResourceAvailability(ids, start, end),
    getCombinedAvailability(ids, start, end, ids.length),
  ]);
  return { ids, perFriend: ids.map((id) => free[id] ?? []), shared };
}

export async function readMeet(): Promise<MeetView> {
  return readFreeTime(await ensureMeetFriends());
}
