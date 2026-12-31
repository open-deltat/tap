"use server";

import { dt } from "../lib/deltat";
import type { Hold } from "@open-deltat/client";

export async function getMultiResourceHolds(
  resourceIds: string[]
): Promise<Record<string, Hold[]>> {
  return dt.holds.getMany(resourceIds);
}
