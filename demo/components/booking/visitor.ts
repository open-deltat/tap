import { myContact } from "@open-deltat/examples/actions/meeting-requests";
import { getSessionPrincipal, getSignInContact } from "@open-deltat/examples/lib/auth-session";
import { ownsAll } from "@open-deltat/examples/lib/bookable-service";
import { guestMail } from "@open-deltat/examples/lib/guest-mail-live";
import { autoPay } from "@open-deltat/examples/lib/payments-live";
import { publicRegistry } from "@open-deltat/examples/lib/public-registry";
import { prefillFrom } from "./prefill";

/**
 * What the booking page of this calendar knows about who is looking, before they type anything. On
 * somebody's own server (`onTheirServer`) the email is left for the person to type or not: that server is
 * told nothing about them that they did not write there themselves, and nobody mails them from it.
 */
export async function readVisitor(calendarId: string, { onTheirServer = false } = {}) {
  const person = await getSessionPrincipal();
  // A signed-in visitor's name and email start the form: what sign-in kept (no network), else, for a
  // session from before that was kept, the identity provider's userinfo where it answers.
  const contact = (await getSignInContact()) ?? (person ? await myContact() : null);
  const prefill = prefillFrom(contact);
  return {
    signedIn: person !== null,
    isOwner: ownsAll(publicRegistry, [calendarId], person?.principalId ?? null),
    prefill: onTheirServer ? { ...prefill, email: "" } : prefill,
    autoPayCard: person ? (autoPay.cardFor(person.principalId)?.label ?? null) : null,
    mailOn: guestMail.on && !onTheirServer,
  };
}
