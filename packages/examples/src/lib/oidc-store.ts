import { createHash } from "node:crypto";
import type { Adapter, AdapterPayload } from "oidc-provider";
import { z } from "zod";
import type { StoreFile } from "./move-files";
import { readStrictly, sharedRows } from "./shared-rows";

// What the sign-in library asks us to remember. Sign-ins and connected assistants outlive a restart,
// so they are on disk; a sign-in that is under way is not worth keeping and stays in memory.

const KEPT = ["Client", "Grant", "RefreshToken", "Session"];
/** An assistant that registered and was never let in is forgotten after a day. Anybody can register one. */
const UNUSED_CLIENT_MS = 24 * 3_600_000;
export const MAX_CLIENTS = 2_000;
const MAX_KEPT = 100_000;
/** Anybody can begin a sign-in and leave it there. Beyond this many, the oldest is dropped. */
export const MAX_UNDER_WAY = 10_000;

const Row = z.object({ payload: z.looseObject({}), until: z.number().nullable() });
type Row = z.infer<typeof Row>;
const OldFile = z.object({ version: z.literal(1), rows: z.array(z.tuple([z.string(), Row])) });
export const signInsFile: StoreFile = {
  rowsOf: (file) => OldFile.parse(file).rows,
  fileOf: (rows) => ({ version: 1, rows }),
};

/** An id can be the secret itself (a refresh token is its own id), so the rows are kept by its hash. */
const keyOf = (model: string, id: string) => `${model}:${createHash("sha256").update(id).digest("base64url")}`;

/**
 * `signedIn` says whether an account id, as the library knows it, still stands. What belongs to one
 * that does not is gone: a new password ends every sign-in and every assistant from before it.
 */
export function openOidcStore(path: string, signedIn: (accountId: string) => boolean, now: () => number = Date.now): (model: string) => Adapter {
  const onDisk = sharedRows(path, signInsFile, (rows) => new Map(rows.map(([key, row]) => [key, readStrictly(path, Row, row)])));
  // Sign-ins that cannot be read stop the server here, and not at the first person who comes back.
  onDisk.now();
  const underWay = new Map<string, Row>();

  const stands = ({ payload, until }: Row) => (until === null || until > now()) && (typeof payload.accountId !== "string" || signedIn(payload.accountId));
  /** Assistants nobody has let in, the oldest first. */
  const unusedClients = () => {
    const kept = [...onDisk.now()].filter(([, row]) => stands(row));
    const used = new Set(kept.filter(([key]) => key.startsWith("Grant:")).map(([, row]) => row.payload.clientId));
    return kept.filter(([key, { payload }]) => key.startsWith("Client:") && !used.has(payload.client_id));
  };

  return (model) => {
    const kept = KEPT.includes(model);
    const rows = (): ReadonlyMap<string, Row> => (kept ? onDisk.now() : underWay);
    const change = (put: readonly [string, Row][], remove: readonly string[]) => {
      if (kept) return onDisk.change(put, remove);
      remove.forEach((key) => underWay.delete(key));
      put.forEach(([key, row]) => underWay.set(key, row));
    };
    /** What goes when one is added. */
    const makeRoom = (): string[] => {
      if (!kept) return underWay.size >= MAX_UNDER_WAY ? [...underWay.keys()].slice(0, 1) : [];
      const over = [...onDisk.now()].filter(([, row]) => !stands(row)).map(([key]) => key);
      const unused = unusedClients();
      const forgotten = unused.filter(([, { payload }]) => Number(payload.client_id_issued_at) * 1000 < now() - UNUSED_CLIENT_MS).map(([key]) => key);
      const gone = new Set([...over, ...forgotten]);
      if (model === "Client" && [...onDisk.now().keys()].filter((key) => key.startsWith("Client:") && !gone.has(key)).length >= MAX_CLIENTS) {
        const oldest = unused.find(([key]) => !gone.has(key));
        if (oldest) gone.add(oldest[0]);
      }
      if (onDisk.now().size - gone.size >= MAX_KEPT) throw new Error("The sign-in store is full.");
      return [...gone];
    };
    const read = (key: string): AdapterPayload | undefined => {
      const row = rows().get(key);
      return row && stands(row) ? { ...row.payload } : undefined;
    };
    return {
      async upsert(id, { jti, ...rest }, expiresIn) {
        const key = keyOf(model, id);
        const payload = model === "RefreshToken" || jti === undefined ? rest : { ...rest, jti };
        change([[key, { payload, until: expiresIn ? now() + expiresIn * 1000 : null }]], rows().has(key) ? [] : makeRoom());
      },
      async find(id) {
        const found = read(keyOf(model, id));
        return found && model === "RefreshToken" ? { ...found, jti: id } : found;
      },
      async findByUid(uid) {
        const found = [...rows()].find(([key, row]) => key.startsWith(`${model}:`) && row.payload.uid === uid);
        return found && read(found[0]);
      },
      findByUserCode: async () => undefined,
      async consume(id) {
        const key = keyOf(model, id);
        const row = rows().get(key);
        if (row) change([[key, { ...row, payload: { ...row.payload, consumed: Math.floor(now() / 1000) } }]], []);
      },
      async destroy(id) {
        const key = keyOf(model, id);
        if (rows().has(key)) change([], [key]);
      },
      async revokeByGrantId(grantId) {
        change([], [...rows()].filter(([key, row]) => key.startsWith(`${model}:`) && row.payload.grantId === grantId).map(([key]) => key));
      },
    };
  };
}
