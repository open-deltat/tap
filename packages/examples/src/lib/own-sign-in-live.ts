import type { IncomingMessage } from "node:http";
import { accounts, openWelcome } from "./accounts-live";
import { addressBlock } from "./address-block";
import { openOwnSignIn, type OwnSignIn } from "./own-sign-in";
import { signsInByItself } from "./own-site";
import { publicBaseUrl } from "./public-base-url";
import { createRateLimiter } from "./rate-limit";

// Opened by server.ts, which answers the protocol's requests; read by the sign-in page, which Next
// renders from a separate module graph in the same process.
const shared = globalThis as typeof globalThis & { __deltatOwnSignIn?: OwnSignIn };

export async function startOwnSignIn(addressOf: (req: IncomingMessage) => string): Promise<OwnSignIn | null> {
  if (!signsInByItself() || !publicBaseUrl) return null;
  return (shared.__deltatOwnSignIn ??= await openOwnSignIn({
    issuer: publicBaseUrl,
    accounts: accounts(),
    openWelcome,
    secret: process.env.SESSION_SECRET?.trim() ?? "",
    keysPath: process.env.SIGN_IN_KEYS_PATH?.trim() || "./data/sign-in-keys.json",
    storePath: process.env.SIGN_INS_PATH?.trim() || "./data/sign-ins.json",
    // Enough for everybody in one clubhouse, who share an address.
    startsFrom: createRateLimiter({ limit: 300, windowMs: 15 * 60_000 }),
    triesFrom: createRateLimiter({ limit: 20, windowMs: 15 * 60_000 }),
    arrivals: createRateLimiter({ limit: 30, windowMs: 3_600_000 }),
    addressOf: (req) => addressBlock(addressOf(req)),
  }));
}

export const ownSignIn = (): OwnSignIn | null => shared.__deltatOwnSignIn ?? null;
