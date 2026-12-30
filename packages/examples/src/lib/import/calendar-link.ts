import { askable, withoutWebcal, type Fetched, type PublicFetch } from "../public-fetch";
import { MAX_SOURCE_BYTES, TOO_BIG } from "./read-source";
import type { Read } from "./source";

// Reading an old calendar at the link its owner gave. Where such a link may lead is public-fetch.ts's
// business; here is what the owner hears when it leads nowhere.

const TIMEOUT_MS = 15_000;
const MAX_LINK_LENGTH = 2_000;

const NOT_A_LINK = "That is not a link to a calendar. It starts with https:// or webcal://.";
const NOT_PUBLIC = "That link does not lead to a public address, so it was not opened.";
const NOT_REACHED = "Nothing answered at that link. Check it, or give us the file instead.";
const TOO_SLOW = "That link took too long to answer. Try again, or give us the file instead.";
const PACKED = "The other side sends that calendar in a form that is not read here. Give us the file instead.";

const refusedWith = (status: number): string => {
  if (status === 200) return PACKED;
  return status === 401 || status === 403 || status === 404 || status === 410
    ? "That link does not open. It may have been reset or needs a sign-in. Copy the calendar's secret or public iCal address again."
    : `The other side answered with an error (${status}). Try again later, or give us the file instead.`;
};

const saidOf = (refused: Extract<Fetched, { ok: false }>): string => {
  switch (refused.why) {
    case "address":
      return NOT_PUBLIC;
    case "down":
      return NOT_REACHED;
    case "slow":
      return TOO_SLOW;
    case "big":
      return TOO_BIG;
    case "status":
      return refusedWith(refused.status);
  }
};

/** The link as it is fetched, or null for one that is none. */
export function calendarUrl(raw: string): URL | null {
  const link = raw.trim();
  return link.length <= MAX_LINK_LENGTH ? askable(withoutWebcal(link)) : null;
}

export async function readLink(link: string, fetchPublic: PublicFetch): Promise<Read<Uint8Array>> {
  const url = calendarUrl(link);
  if (!url) return { ok: false, error: NOT_A_LINK };
  const got = await fetchPublic(url.href, { maxBytes: MAX_SOURCE_BYTES, ms: TIMEOUT_MS });
  return got.ok ? { ok: true, value: got.body } : { ok: false, error: saidOf(got) };
}
