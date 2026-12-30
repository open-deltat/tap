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

export function openSavedCardStore(path: string): SavedCardStore {
  // A damaged file throws. Read as empty, it would leave cards at Stripe that nobody can remove.
  const rows = new Map(
    existsSync(path)
      ? z
          .object({ rows: z.array(SavedCard) })
          .parse(JSON.parse(readFileSync(path, "utf-8")))
          .rows.map((s) => [s.account, s])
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
