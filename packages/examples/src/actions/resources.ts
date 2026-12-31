"use server";

import { dt } from "../lib/deltat";
import * as store from "../lib/store";
import type { Resource, ResourceMeta } from "../lib/schemas";
import type { Resource as DeltaTResource } from "@open-deltat/client";

function toResource(r: DeltaTResource, meta?: ResourceMeta): Resource {
  return {
    ...r,
    slotMinutes: meta?.slotMinutes ?? 60,
    bufferMinutes: (r.bufferAfter ?? 0) / 60_000,
    price: meta?.price ?? null,
    maxGuests: meta?.maxGuests,
    section: meta?.section,
  };
}

export async function getResources(): Promise<Resource[]> {
  const dtResources = await dt.resources.get();
  const allMeta = store.getAll();
  return dtResources.map((r) => toResource(r, allMeta.get(r.id)));
}
