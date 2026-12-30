import { openSigningKey, type SigningKey } from "./network-publish";

// The key this server signs with: what it lists (network-live.ts), and the name it has at delt.at
// (names-live.ts). Opened once, because two that are made at the same moment would be two keys, and
// the name would belong to the one that is lost.

export const signingKeyPath = (): string => process.env.LISTING_KEY_PATH?.trim() || "./data/listing-key.json";

const shared = globalThis as typeof globalThis & { __deltatSigningKey?: Promise<SigningKey> };

export function signingKey(): Promise<SigningKey> {
  const opened = (shared.__deltatSigningKey ??= openSigningKey(signingKeyPath()));
  opened.catch(() => delete shared.__deltatSigningKey);
  return opened;
}
