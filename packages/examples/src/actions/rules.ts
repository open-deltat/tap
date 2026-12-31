"use server";

import { dt } from "../lib/deltat";
import type { Rule } from "@open-deltat/client";

export async function getRulesForResource(
  resourceId: string
): Promise<Rule[]> {
  return dt.rules.get(resourceId);
}
