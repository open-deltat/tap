import Stripe from "stripe";
import type { Purchase } from "./purchases";

// What a purchase needs from a card provider, and Stripe as the one that provides it.
//
// Every call names the calendar owner's own Stripe account: the owner is the merchant, the money goes
// to them directly and never through us (PAY-04). Every call can be repeated without charging or
// refunding twice, which is what lets purchase-service.ts run a step again after a crash.

export type CheckoutState =
  | { readonly kind: "open" }
  | { readonly kind: "authorized"; readonly paymentId: string }
  | { readonly kind: "closed" };

export type CardSetupState =
  | { readonly kind: "open" }
  | { readonly kind: "saved"; readonly card: { readonly id: string; readonly label: string } }
  | { readonly kind: "closed" };

export interface CardPayments {
  /** Someone who can save a card. The same person gets the same one again. */
  createPayer(payerRef: string): Promise<string>;
  /** A page where the person saves a card. Nothing is charged there. */
  openCardSetup(customerId: string, returnUrl: string): Promise<{ setupId: string; url: string }>;
  readCardSetup(setupId: string): Promise<CardSetupState>;
  forgetCard(cardId: string): Promise<void>;
  /**
   * Reserve the amount on a saved card, without a page. Null when the bank declines or wants the person
   * to confirm; throws when nobody can tell.
   */
  reserve(purchase: Purchase, card: { customerId: string; cardId: string }): Promise<{ paymentId: string } | null>;
  /** A page where the person pays. The card is only checked and reserved: nothing is charged. */
  openCheckout(purchase: Purchase): Promise<{ id: string; url: string }>;
  readCheckout(seller: string, checkoutId: string): Promise<CheckoutState>;
  /** Stop taking payment on it. Someone may have paid a moment before, so the answer says what it is now. */
  closeCheckout(seller: string, checkoutId: string): Promise<CheckoutState>;
  /** Charge what was reserved. False when it can never be charged; throws when nobody can tell. */
  charge(seller: string, paymentId: string): Promise<boolean>;
  /** Let go of a reservation, or refund the full amount if it was already charged. */
  giveBack(seller: string, paymentId: string): Promise<void>;
  /** An account for a calendar's owner. The same owner gets the same one again. */
  createSeller(ownerRef: string): Promise<string>;
  /** Where the owner gives Stripe their details, on Stripe's own site. */
  onboardingUrl(seller: string, returnUrl: string): Promise<string>;
  canCharge(seller: string): Promise<boolean>;
}

/** Stripe refuses a page that closes in under 30 minutes. Ours is closed much earlier, with the hold. */
const CHECKOUT_LIFETIME_S = 45 * 60;

function checkoutState(session: Stripe.Checkout.Session): CheckoutState {
  if (session.status === "open") return { kind: "open" };
  const paymentId = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id;
  return session.status === "complete" && paymentId ? { kind: "authorized", paymentId } : { kind: "closed" };
}

export function stripePayments(secretKey: string): CardPayments {
  const stripe = new Stripe(secretKey, { timeout: 10_000, maxNetworkRetries: 2 });

  const readCheckout = async (seller: string, checkoutId: string) =>
    checkoutState(await stripe.checkout.sessions.retrieve(checkoutId, {}, { stripeAccount: seller }));

  return {
    createPayer: async (payerRef) =>
      (await stripe.customers.create({ metadata: { app: "tap" } }, { idempotencyKey: `payer-${payerRef}` })).id,

    async openCardSetup(customerId, returnUrl) {
      const session = await stripe.checkout.sessions.create({
        mode: "setup",
        allowed_payment_method_types: ["card"],
        customer: customerId,
        success_url: returnUrl,
        cancel_url: returnUrl,
      });
      if (!session.url) throw new Error("Stripe opened a card setup without a page.");
      return { setupId: session.id, url: session.url };
    },

    async readCardSetup(setupId) {
      const session = await stripe.checkout.sessions.retrieve(setupId, { expand: ["setup_intent.payment_method"] });
      if (session.status === "open") return { kind: "open" };
      const setup = session.setup_intent;
      const method = setup !== null && typeof setup === "object" ? setup.payment_method : null;
      if (session.status !== "complete" || method === null || typeof method !== "object" || !method.card) return { kind: "closed" };
      const { brand, last4 } = method.card;
      return { kind: "saved", card: { id: method.id, label: `${brand.charAt(0).toUpperCase()}${brand.slice(1)} •••• ${last4}` } };
    },

    async forgetCard(cardId) {
      await stripe.paymentMethods.detach(cardId).catch((err: unknown) => {
        // Already gone, which is what was asked for.
        if (!(err instanceof Stripe.errors.StripeInvalidRequestError)) throw err;
      });
    },

    async reserve(purchase, { customerId, cardId }) {
      try {
        // The card is saved with us and the owner is the merchant, so their account gets a copy that
        // works for this one payment.
        const copy = await stripe.paymentMethods.create(
          { customer: customerId, payment_method: cardId },
          { stripeAccount: purchase.seller, idempotencyKey: `card-${purchase.id}` }
        );
        const payment = await stripe.paymentIntents.create(
          {
            amount: purchase.amountCents,
            currency: purchase.currency.toLowerCase(),
            payment_method: copy.id,
            allowed_payment_method_types: ["card"],
            capture_method: "manual",
            confirm: true,
            // A bank that wants the person to confirm counts as a no here; Stripe's page can ask them.
            error_on_requires_action: true,
            description: `${purchase.page.title}, ${purchase.page.when}`,
            // They never see a page of Stripe's, so the receipt is how they notice a charge.
            receipt_email: purchase.booker?.email ?? undefined,
            metadata: { app: "tap", purchase: purchase.id },
          },
          { stripeAccount: purchase.seller, idempotencyKey: `reserve-${purchase.id}` }
        );
        return payment.status === "requires_capture" ? { paymentId: payment.id } : null;
      } catch (err) {
        if (err instanceof Stripe.errors.StripeCardError) return null;
        if (err instanceof Stripe.errors.StripeInvalidRequestError) {
          console.error("A saved card could not be used:", err.message);
          return null;
        }
        throw err;
      }
    },

    async openCheckout(purchase) {
      const { page } = purchase;
      const session = await stripe.checkout.sessions.create(
        {
          mode: "payment",
          // Only what can be reserved first and charged later.
          allowed_payment_method_types: ["card"],
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: purchase.currency.toLowerCase(),
                unit_amount: purchase.amountCents,
                product_data: { name: page.title, description: page.when },
              },
            },
          ],
          // Already typed on our page, so Stripe does not ask for it again.
          customer_email: purchase.booker?.email ?? undefined,
          payment_intent_data: { capture_method: "manual", metadata: { app: "tap", purchase: purchase.id } },
          metadata: { app: "tap", purchase: purchase.id },
          success_url: page.returnUrl,
          cancel_url: page.returnUrl,
          expires_at: Math.floor(purchase.createdAt / 1000) + CHECKOUT_LIFETIME_S,
        },
        { stripeAccount: purchase.seller, idempotencyKey: `checkout-${purchase.id}` }
      );
      if (!session.url) throw new Error("Stripe opened a checkout without a page.");
      return { id: session.id, url: session.url };
    },

    readCheckout,

    async closeCheckout(seller, checkoutId) {
      // Refused when it is already paid or closed. The read below says which.
      await stripe.checkout.sessions.expire(checkoutId, {}, { stripeAccount: seller }).catch(() => undefined);
      return readCheckout(seller, checkoutId);
    },

    async charge(seller, paymentId) {
      const failure = await stripe.paymentIntents
        .capture(paymentId, {}, { stripeAccount: seller })
        .then(() => null, (err: unknown) => err);
      const { status } = await stripe.paymentIntents.retrieve(paymentId, {}, { stripeAccount: seller });
      if (status === "succeeded") return true;
      if (status === "requires_capture") throw failure ?? new Error("The charge is not through yet.");
      return false;
    },

    async giveBack(seller, paymentId) {
      const opts = { stripeAccount: seller };
      const payment = await stripe.paymentIntents.retrieve(paymentId, { expand: ["latest_charge"] }, opts);
      if (payment.status === "canceled") return;
      if (payment.status !== "succeeded") {
        await stripe.paymentIntents.cancel(paymentId, {}, opts);
        return;
      }
      const charge = payment.latest_charge;
      if (charge !== null && typeof charge === "object" && charge.refunded) return;
      // Always the full amount, so Stripe itself refuses a second one.
      await stripe.refunds.create({ payment_intent: paymentId }, opts);
    },

    async createSeller(ownerRef) {
      const account = await stripe.accounts.create(
        {
          // The owner deals with Stripe directly: own login, own fees, own disputes.
          controller: {
            stripe_dashboard: { type: "full" },
            fees: { payer: "account" },
            losses: { payments: "stripe" },
            requirement_collection: "stripe",
          },
          metadata: { app: "tap" },
        },
        { idempotencyKey: `seller-${ownerRef}` }
      );
      return account.id;
    },

    async onboardingUrl(seller, returnUrl) {
      const link = await stripe.accountLinks.create({
        account: seller,
        type: "account_onboarding",
        refresh_url: returnUrl,
        return_url: returnUrl,
      });
      return link.url;
    },

    canCharge: async (seller) => (await stripe.accounts.retrieve(seller)).charges_enabled,
  };
}
