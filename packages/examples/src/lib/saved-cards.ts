import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

/** Who has a card saved for auto-pay. The card itself is at Stripe. One file, one process, like the registry beside it. */

const SavedCard = z.object({
  /** The account (`iss#sub`) the card belongs to. */
  account: z.string(),
  customerId: z.string(),
  /** A Stripe page for saving a card that was opened and not read back yet. */
  setupId: z.string().nullable(),
  /** `label` is what the person recognises it by: "Visa •••• 4242". */
  card: z.object({ id: z.string(), label: z.string() }).nullable(),
  /** Whether booking charges the card straight away. */
  on: z.boolean(),
});
export type SavedCard = Readonly<z.infer<typeof SavedCard>>;

export interface SavedCardStore {
  get(account: string): SavedCard | undefined;
  save(saved: SavedCard): SavedCard;
}

/** `canonicalAccount` maps a stored account to the one id its person has now (auth-config.ts canonicalPrincipalId). */
export function openSavedCardStore(path: string, { canonicalAccount = (account) => account }: { canonicalAccount?: (account: string) => string } = {}): SavedCardStore {
  // A damaged file throws. Read as empty, it would leave cards at Stripe that nobody can remove.
  const rows = new Map(
    existsSync(path)
      ? z
          .object({ rows: z.array(SavedCard) })
          .parse(JSON.parse(readFileSync(path, "utf-8")))
          // Two rows of one person: the one with a card goes last, and so is the one kept.
          .rows.toSorted((a, b) => Number(a.card !== null) - Number(b.card !== null))
          .map((s) => [canonicalAccount(s.account), { ...s, account: canonicalAccount(s.account) }])
      : []
  );
  return {
    get: (account) => rows.get(account),
    save(saved) {
      rows.set(saved.account, saved);
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.tmp`;
      writeFileSync(tmp, JSON.stringify({ rows: [...rows.values()] }));
      renameSync(tmp, path);
      return saved;
    },
  };
}
