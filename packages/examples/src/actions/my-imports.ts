"use server";

import { getSessionPrincipal } from "../lib/auth-session";
import type { Outcome } from "../lib/bookable-service";
import type { ImportView } from "../lib/import/import-service";
import { imports } from "../lib/import/imports-live";

// The calendars an owner brought over. Bringing one over and switching to it can need a file, so both
// go through /api/import.

const SIGN_IN = { ok: false, error: "Sign in again, then try once more." } as const;
const owner = async (): Promise<string | null> => (await getSessionPrincipal())?.principalId ?? null;

export async function myImports(): Promise<ImportView[]> {
  const me = await owner();
  return me === null ? [] : imports.list(me);
}

export async function undoImport(importId: string): Promise<Outcome<null>> {
  const me = await owner();
  return me === null ? SIGN_IN : imports.undo(me, String(importId));
}
