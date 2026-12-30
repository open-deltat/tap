import { myContact } from "@open-deltat/examples/actions/meeting-requests";
import { getSessionPrincipal, getSignInContact } from "@open-deltat/examples/lib/auth-session";
import { guestMail } from "@open-deltat/examples/lib/guest-mail-live";
import { autoPay } from "@open-deltat/examples/lib/payments-live";
import { prefillFrom } from "./prefill";

/** What a booking page knows about who is looking, before they type anything. */
export async function readVisitor() {
  const person = await getSessionPrincipal();
  // A signed-in visitor's name and email start the form: what sign-in kept (no network), else, for a
  // session from before that was kept, the identity provider's userinfo where it answers.
  const contact = (await getSignInContact()) ?? (person ? await myContact() : null);
  return {
    signedIn: person !== null,
    prefill: prefillFrom(contact),
    autoPayCard: person ? (autoPay.cardFor(person.principalId)?.label ?? null) : null,
    mailOn: guestMail.on,
  };
}
