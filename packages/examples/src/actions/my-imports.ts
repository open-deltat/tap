"use server";

import { getSessionPrincipal } from "../lib/auth-session";
import type { Outcome } from "../lib/bookable-service";
import { StartSchema, type Difference, type ImportView } from "../lib/import/import-service";
import { imports } from "../lib/import/imports-live";

// What the owner does with a calendar brought over, once it is there. Bringing one over needs a file,
// which goes through /api/import.

const SIGN_IN = { ok: false, error: "Sign in again, then try once more." } as const;
const owner = async (): Promise<string | null> => (await getSessionPrincipal())?.principalId ?? null;

export async function myImports(): Promise<ImportView[]> {
  const me = await owner();
  return me === null ? [] : imports.list(me);
}

export async function setImportStart(importId: string, start: unknown): Promise<Outcome<ImportView>> {
  const me = await owner();
  if (me === null) return SIGN_IN;
  const wanted = StartSchema.safeParse(start);
  return wanted.success ? imports.setStart(me, String(importId), wanted.data) : { ok: false, error: wanted.error.issues[0]?.message ?? "Pick when it opens." };
}

/** Read the link again now. */
export async function readImportAgain(importId: string): Promise<Outcome<Difference>> {
  const me = await owner();
  return me === null ? SIGN_IN : imports.refresh(me, String(importId), { source: null, gone: "remove", apply: true });
}

export async function undoImport(importId: string): Promise<Outcome<null>> {
  const me = await owner();
  return me === null ? SIGN_IN : imports.undo(me, String(importId));
}
