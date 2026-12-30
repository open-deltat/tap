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

/** `canonicalAccount` maps a stored owner to the one id that person has now (auth-config.ts canonicalPrincipalId). */
export function openSellerAccountStore(path: string, { canonicalAccount = (account) => account }: { canonicalAccount?: (account: string) => string } = {}): SellerAccountStore {
  // A damaged file throws. Read as empty, it would make every paid calendar free without a word.
  const rows = new Map(
    existsSync(path)
      ? z
          .object({ rows: z.array(SellerAccount) })
          .parse(JSON.parse(readFileSync(path, "utf-8")))
          // Two rows of one person: the one Stripe has finished with goes last, and so is the one kept.
          .rows.toSorted((a, b) => Number(a.status !== "new") - Number(b.status !== "new"))
          .map((a) => [canonicalAccount(a.owner), { ...a, owner: canonicalAccount(a.owner) }])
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
