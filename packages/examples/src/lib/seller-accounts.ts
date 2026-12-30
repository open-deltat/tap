import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

/** Which Stripe account belongs to which calendar owner. One file, one process, like the registry beside it. */

const SellerAccount = z.object({
  /** The owner's principal (`iss#sub`). */
  owner: z.string(),
  accountId: z.string(),
  /**
   * "new" until Stripe has what it needs from the owner, "ready" while cards can be charged, "paused"
   * when Stripe stops that later. A paused owner's times are still paid times: never given away free.
   */
  status: z.enum(["new", "ready", "paused"]),
});
export type SellerAccount = Readonly<z.infer<typeof SellerAccount>>;

export interface SellerAccountStore {
  get(owner: string): SellerAccount | undefined;
  save(account: SellerAccount): void;
}

export function openSellerAccountStore(path: string): SellerAccountStore {
  // A damaged file throws. Read as empty, it would make every paid calendar free without a word.
  const rows = new Map(
    existsSync(path)
      ? z
          .object({ rows: z.array(SellerAccount) })
          .parse(JSON.parse(readFileSync(path, "utf-8")))
          .rows.map((a) => [a.owner, a])
      : []
  );
  return {
    get: (owner) => rows.get(owner),
    save(account) {
      rows.set(account.owner, account);
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.tmp`;
      writeFileSync(tmp, JSON.stringify({ rows: [...rows.values()] }));
      renameSync(tmp, path);
    },
  };
}
