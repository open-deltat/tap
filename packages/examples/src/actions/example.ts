"use server";

import { getSessionPrincipal } from "../lib/auth-session";
import type { Outcome } from "../lib/bookable-service";
import { examples } from "../lib/examples-live";
import { createRateLimiter } from "../lib/rate-limit";

// The made-up business on the dashboard. Whose it is comes from the session alone, so nobody can open
// or remove one for somebody else.

/** Opening one writes a hundred bookings. */
const perPersonOpens = createRateLimiter({ limit: 10, windowMs: 3_600_000 });

/** Open the signed-in person's own example, or the one they have open. `zone` is their browser's. */
export async function openExample(zone: string): Promise<Outcome<{ id: string }>> {
  const person = await getSessionPrincipal();
  if (!person) return { ok: false, error: "Sign in to open the example." };
  if (!perPersonOpens.check(person.principalId).allowed) return { ok: false, error: "That was often enough for one hour. Try again later." };
  return examples.open(person.principalId, String(zone));
}

export async function removeExample(): Promise<Outcome<null>> {
  const person = await getSessionPrincipal();
  if (!person) return { ok: false, error: "Sign in to remove the example." };
  return examples.remove(person.principalId);
}
