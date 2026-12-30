import { createHash } from "node:crypto";
import type { Adapter, AdapterPayload } from "oidc-provider";
import { z } from "zod";
import { readJsonFile, writeJsonFile } from "./json-file";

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
const StoreFile = z.object({ version: z.literal(1), rows: z.array(z.tuple([z.string(), Row])) });

/** An id can be the secret itself (a refresh token is its own id), so the file is keyed by hashes. */
const keyOf = (model: string, id: string) => `${model}:${createHash("sha256").update(id).digest("base64url")}`;

/**
 * `signedIn` says whether an account id, as the library knows it, still stands. What belongs to one
 * that does not is gone: a new password ends every sign-in and every assistant from before it.
 */
export function openOidcStore(path: string, signedIn: (accountId: string) => boolean, now: () => number = Date.now): (model: string) => Adapter {
  const keptRows = new Map<string, Row>(readJsonFile(path, StoreFile, { version: 1, rows: [] }).rows);
  const underWay = new Map<string, Row>();

  const stands = ({ payload, until }: Row) => (until === null || until > now()) && (typeof payload.accountId !== "string" || signedIn(payload.accountId));
  /** Assistants nobody has let in, the oldest first. */
  const unusedClients = () => {
    const used = new Set([...keptRows].filter(([key]) => key.startsWith("Grant:")).map(([, row]) => row.payload.clientId));
    return [...keptRows].filter(([key, { payload }]) => key.startsWith("Client:") && !used.has(payload.client_id));
  };
  const sweep = () => {
    for (const [key, row] of keptRows) if (!stands(row)) keptRows.delete(key);
    for (const [key, { payload }] of unusedClients()) if (Number(payload.client_id_issued_at) * 1000 < now() - UNUSED_CLIENT_MS) keptRows.delete(key);
  };

  return (model) => {
    const kept = KEPT.includes(model);
    const rows = kept ? keptRows : underWay;
    const save = () => {
      if (kept) writeJsonFile(path, { version: 1, rows: [...keptRows] });
    };
    const makeRoom = () => {
      if (!kept) {
        const [oldest] = underWay.keys();
        if (underWay.size >= MAX_UNDER_WAY && oldest !== undefined) underWay.delete(oldest);
        return;
      }
      sweep();
      if (model === "Client" && [...keptRows.keys()].filter((key) => key.startsWith("Client:")).length >= MAX_CLIENTS) {
        const [oldest] = unusedClients();
        if (oldest) keptRows.delete(oldest[0]);
      }
      if (keptRows.size >= MAX_KEPT) throw new Error("The sign-in store is full.");
    };
    const read = (key: string): AdapterPayload | undefined => {
      const row = rows.get(key);
      return row && stands(row) ? { ...row.payload } : undefined;
    };
    return {
      async upsert(id, { jti, ...rest }, expiresIn) {
        const key = keyOf(model, id);
        const payload = model === "RefreshToken" || jti === undefined ? rest : { ...rest, jti };
        if (!rows.has(key)) makeRoom();
        rows.set(key, { payload, until: expiresIn ? now() + expiresIn * 1000 : null });
        save();
      },
      async find(id) {
        const found = read(keyOf(model, id));
        return found && model === "RefreshToken" ? { ...found, jti: id } : found;
      },
      async findByUid(uid) {
        const found = [...rows].find(([key, row]) => key.startsWith(`${model}:`) && row.payload.uid === uid);
        return found && read(found[0]);
      },
      findByUserCode: async () => undefined,
      async consume(id) {
        const key = keyOf(model, id);
        const row = rows.get(key);
        if (!row) return;
        rows.set(key, { ...row, payload: { ...row.payload, consumed: Math.floor(now() / 1000) } });
        save();
      },
      async destroy(id) {
        if (rows.delete(keyOf(model, id))) save();
      },
      async revokeByGrantId(grantId) {
        const mine = [...rows].filter(([key, row]) => key.startsWith(`${model}:`) && row.payload.grantId === grantId);
        mine.forEach(([key]) => rows.delete(key));
        if (mine.length > 0) save();
      },
    };
  };
}
