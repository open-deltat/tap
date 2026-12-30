import { dtPublic } from "./deltat";
import { noGuestNotes, openGuestMail, type GuestMail } from "./guest-mail";
import { mailServerFrom } from "./mail-server";
import { publicBaseUrl } from "./public-base-url";

// The one process-wide outbox for messages to guests. On globalThis for the registry's reason
// (public-registry.ts): two copies would send everything twice.
const shared = globalThis as typeof globalThis & { __deltatGuestMail?: GuestMail };

function open(): GuestMail {
  const server = mailServerFrom(process.env.MAIL_URL);
  if (!server) return { ...noGuestNotes, run: async () => {}, erase: () => 0 };
  return openGuestMail(process.env.GUEST_MAIL_PATH?.trim() || "./data/guest-mail.json", { server, dt: dtPublic, site: publicBaseUrl });
}

export const guestMail: GuestMail = (shared.__deltatGuestMail ??= open());
