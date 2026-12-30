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
const MAX_ROWS = 100_000;

const Row = z.object({ payload: z.looseObject({}), until: z.number().nullable() });
type Row = z.infer<typeof Row>;
const StoreFile = z.object({ version: z.literal(1), rows: z.array(z.tuple([z.string(), Row])) });

/** An id can be the secret itself (a refresh token is its own id), so the file is keyed by hashes. */
const keyOf = (model: string, id: string) => `${model}:${createHash("sha256").update(id).digest("base64url")}`;

export function openOidcStore(path: string, now: () => number = Date.now): (model: string) => Adapter {
  const rows = new Map<string, Row>(readJsonFile(path, StoreFile, { version: 1, rows: [] }).rows);
  const kept = (key: string) => KEPT.some((model) => key.startsWith(`${model}:`));

  const sweep = () => {
    const usedClients = new Set([...rows].filter(([key]) => key.startsWith("Grant:")).map(([, row]) => row.payload.clientId));
    for (const [key, { payload, until }] of rows) {
      const unused = key.startsWith("Client:") && !usedClients.has(payload.client_id) && Number(payload.client_id_issued_at) * 1000 < now() - UNUSED_CLIENT_MS;
      if (unused || (until !== null && until <= now())) rows.delete(key);
    }
  };
  const change = (key: string, act: () => void) => {
    act();
    if (!kept(key)) return;
    sweep();
    writeJsonFile(path, { version: 1, rows: [...rows].filter(([k]) => kept(k)) });
  };

  return (model) => {
    const read = (key: string): AdapterPayload | undefined => {
      const row = rows.get(key);
      return row && (row.until === null || row.until > now()) ? { ...row.payload } : undefined;
    };
    return {
      async upsert(id, { jti, ...rest }, expiresIn) {
        const key = keyOf(model, id);
        const payload = model === "RefreshToken" || jti === undefined ? rest : { ...rest, jti };
        const count = [...rows.keys()].filter((k) => k.startsWith(`${model}:`)).length;
        if (!rows.has(key) && (rows.size >= MAX_ROWS || (model === "Client" && count >= MAX_CLIENTS))) throw new Error("The sign-in store is full.");
        change(key, () => rows.set(key, { payload, until: expiresIn ? now() + expiresIn * 1000 : null }));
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
        if (row) change(key, () => rows.set(key, { ...row, payload: { ...row.payload, consumed: Math.floor(now() / 1000) } }));
      },
      async destroy(id) {
        const key = keyOf(model, id);
        if (rows.has(key)) change(key, () => rows.delete(key));
      },
      async revokeByGrantId(grantId) {
        const mine = [...rows].filter(([key, row]) => key.startsWith(`${model}:`) && row.payload.grantId === grantId).map(([key]) => key);
        const [first] = mine;
        if (first) change(first, () => mine.forEach((key) => rows.delete(key)));
      },
    };
  };
}
