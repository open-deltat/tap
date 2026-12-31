import { canonicalPrincipalId } from "./auth-config";
import { createAutoPay, type AutoPay } from "./auto-pay";
import { dtPublic } from "./deltat";
import { bookingDetails } from "./booking-details-live";
import { stripePayments, type CardPayments } from "./card-payments";
import { guestMail } from "./guest-mail-live";
import { openHolds } from "./open-holds-live";
import { publicRegistry } from "./public-registry";
import { createPurchases, type Purchases } from "./purchase-service";
import { openPurchaseStore, type PurchaseStore } from "./purchases";
import { openSavedCardStore } from "./saved-cards";
import { openSellerAccountStore } from "./seller-accounts";

/**
 * Stripe, only with a test key. Real money needs terms of sale, a refund policy and invoices first, so
 * a live key set by mistake must not start charging people.
 */
function cardProvider(): CardPayments | null {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key) return null;
  if (key.startsWith("sk_test_") || key.startsWith("rk_test_")) return stripePayments(key);
  console.error("STRIPE_SECRET_KEY is not a test key. Card payments stay off.");
  return null;
}

// The one process-wide payment service. On globalThis for the registry's reason (public-registry.ts):
// the timer in the custom server and the pages in the Next app must take turns on the same purchase.
interface Opened {
  readonly payments: Purchases;
  readonly autoPay: AutoPay;
  readonly purchases: PurchaseStore;
}
const shared = globalThis as typeof globalThis & { __deltatPayments?: Opened };

function open(): Opened {
  const cards = cardProvider();
  const canonicalAccount = (account: string) => canonicalPrincipalId(account);
  const purchases = openPurchaseStore(process.env.PURCHASES_PATH?.trim() || "./data/purchases.json", { canonicalAccount });
  const autoPay = createAutoPay({ saved: openSavedCardStore(process.env.SAVED_CARDS_PATH?.trim() || "./data/saved-cards.json", { canonicalAccount }), cards });
  const payments = createPurchases({
    dt: dtPublic,
    registry: publicRegistry,
    openHolds,
    details: bookingDetails,
    purchases,
    sellers: openSellerAccountStore(process.env.SELLER_ACCOUNTS_PATH?.trim() || "./data/seller-accounts.json", { canonicalAccount }),
    autoPay,
    cards,
    mail: guestMail,
    now: Date.now,
  });
  return { payments, autoPay, purchases };
}

export const { payments, autoPay, purchases } = (shared.__deltatPayments ??= open());
