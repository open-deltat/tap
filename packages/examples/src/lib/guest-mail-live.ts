import { typedAddressOf } from "./accounts-live";
import { canonicalPrincipalId } from "./auth-config";
import { dtPublic } from "./deltat";
import { noGuestMail, openGuestMail, type GuestMail } from "./guest-mail";
import { mailServerFrom } from "./mail-server";
import { publicBaseUrl } from "./public-base-url";
import { publicRegistry } from "./public-registry";

// The one process-wide outbox for messages to guests and owners. On globalThis for the registry's
// reason (public-registry.ts): two copies would send everything twice.
const shared = globalThis as typeof globalThis & { __deltatGuestMail?: GuestMail };

function open(): GuestMail {
  const server = mailServerFrom(process.env.MAIL_URL);
  if (!server) return noGuestMail;
  return openGuestMail(process.env.GUEST_MAIL_PATH?.trim() || "./data/guest-mail.json", {
    server,
    dt: dtPublic,
    site: publicBaseUrl,
    typedAddressOf,
    canonicalAccount: (account) => canonicalPrincipalId(account),
    ownerOf: publicRegistry.ownerOf,
  });
}

export const guestMail: GuestMail = (shared.__deltatGuestMail ??= open());
