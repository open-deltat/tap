import { createHash } from "node:crypto";
import type { Outcome } from "./bookable-service";
import { createCalendarWrites } from "./calendar-writes";
import type { CardPayments } from "./card-payments";
import type { SavedCard, SavedCardStore } from "./saved-cards";

// Auto-pay: a person saves a card at Stripe once, and booking a paid time then charges it without
// Stripe's page. Off until they save a card, and theirs to switch off or remove at any time.

export type AutoPayState =
  | { readonly kind: "unavailable" }
  | { readonly kind: "none" }
  | { readonly kind: "saved"; readonly card: string; readonly on: boolean };

export interface AutoPay {
  state(account: string): Promise<AutoPayState>;
  /** Stripe's page for saving a card. Coming back with one switches auto-pay on. */
  setUp(account: string, returnUrl: string): Promise<Outcome<{ url: string }>>;
  turn(account: string, on: boolean): Promise<Outcome<null>>;
  remove(account: string): Promise<Outcome<null>>;
  /** The card a booking may charge right now, or null when it has to go through Stripe's page. */
  cardFor(account: string): { customerId: string; cardId: string; label: string } | null;
}

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const UNREACHABLE = fail("Stripe could not be reached. Try again in a moment.");
const done = { ok: true, value: null } as const;

const stateOf = (saved: SavedCard | undefined): AutoPayState =>
  saved?.card ? { kind: "saved", card: saved.card.label, on: saved.on } : { kind: "none" };

export function createAutoPay(deps: { saved: SavedCardStore; cards: CardPayments | null }): AutoPay {
  const { saved, cards } = deps;
  // One change at a time for each person: two tabs coming back from Stripe read the same new card.
  const inTurn = createCalendarWrites();

  /** Take over the card from a Stripe page the person has finished. */
  const readBack = async (provider: CardPayments, account: string): Promise<SavedCard | undefined> => {
    const row = saved.get(account);
    if (!row?.setupId) return row;
    const seen = await provider.readCardSetup(row.setupId);
    if (seen.kind === "open") return row;
    if (seen.kind === "closed") return saved.save({ ...row, setupId: null });
    const next = saved.save({ ...row, setupId: null, card: seen.card, on: true });
    // The new card already counts. One left at Stripe because this failed is never charged.
    if (row.card) await provider.forgetCard(row.card.id).catch(() => undefined);
    return next;
  };

  return {
    async state(account) {
      if (!cards) return { kind: "unavailable" };
      return stateOf(await inTurn(account, () => readBack(cards, account)).catch(() => saved.get(account)));
    },

    async setUp(account, returnUrl) {
      if (!cards) return fail("Card payments are not set up on this server.");
      return inTurn(account, async () => {
        const row =
          saved.get(account) ??
          saved.save({
            account,
            // Stripe sees a reference that names nobody. It is the same each time, so two clicks make one customer.
            customerId: await cards.createPayer(createHash("sha256").update(account).digest("hex")),
            setupId: null,
            card: null,
            on: false,
          });
        const { setupId, url } = await cards.openCardSetup(row.customerId, returnUrl);
        saved.save({ ...row, setupId });
        return { ok: true as const, value: { url } };
      }).catch((err: unknown) => {
        console.error("Saving a card could not be started:", err instanceof Error ? err.message : "unknown error");
        return UNREACHABLE;
      });
    },

    turn: (account, on) =>
      inTurn(account, async () => {
        const row = saved.get(account);
        if (!row?.card) return fail("There is no saved card on your account.");
        saved.save({ ...row, on });
        return done;
      }),

    remove: (account) =>
      inTurn(account, async () => {
        const row = saved.get(account);
        if (!cards || !row?.card) return done;
        // Off first, so a card that Stripe could not forget right now is at least never charged.
        const off = saved.save({ ...row, on: false });
        await cards.forgetCard(row.card.id);
        saved.save({ ...off, card: null });
        return done;
      }).catch(() => fail("Auto-pay is off, but Stripe could not be reached to remove the card. Try again in a moment.")),

    cardFor(account) {
      const row = cards ? saved.get(account) : undefined;
      return row?.card && row.on ? { customerId: row.customerId, cardId: row.card.id, label: row.card.label } : null;
    },
  };
}
