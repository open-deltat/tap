"use server";

import { NAME, TIERS } from "../examples/stadium/structure";
import { dt } from "../lib/deltat";
import type { Resource } from "../lib/schemas";

/** As the stadium's seed names its sections. */
const sectionName = (ring: number, idx: number, assigned: boolean) =>
  assigned ? `Box ${idx + 1}` : `Sec ${ring + 1}${String(idx + 1).padStart(2, "0")}`;

/** The stadium: itself, its tiers and its sections, with what Δt does not keep about them. */
export async function getResources(): Promise<Resource[]> {
  const all = await dt.resources.get();
  const stadium = all.find((r) => r.parentId === null && r.name === NAME);
  if (!stadium) return [];
  const tiers = TIERS.flatMap((tier, ring): Resource[] => {
    const row = all.find((r) => r.parentId === stadium.id && r.name === tier.name);
    if (!row) return [];
    const byName = new Map(all.filter((r) => r.parentId === row.id).map((r) => [r.name, r]));
    const sections = Array.from({ length: tier.sections }, (_, idx) => ({ idx, r: byName.get(sectionName(ring, idx, tier.assigned)) }));
    return [
      { ...row, bufferMinutes: 0, price: tier.price },
      ...sections.flatMap(({ idx, r }): Resource[] =>
        r
          ? [{ ...r, bufferMinutes: 0, price: tier.price, section: { tier: tier.name, ring, idx, ringCount: tier.sections, assigned: tier.assigned } }]
          : []
      ),
    ];
  });
  return [{ ...stadium, bufferMinutes: 0, price: null }, ...tiers];
}
