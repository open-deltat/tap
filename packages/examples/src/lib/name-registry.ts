import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { z } from "zod";
import { readJsonFile, writeJsonFile } from "./json-file";
import { nameProblem } from "./name-rules";

// Who has which name. First come, first served, one name for each holder. A name belongs to somebody's
// own server, known by its signing key, or to an account on this site; the rules are the same for both.

const DAY_MS = 86_400_000;
/**
 * A name that was given up stays closed to everybody but its last holder for this long. Old links,
 * printed codes and calendar entries would otherwise lead that holder's guests to a stranger.
 */
export const GIVEN_UP_CLOSED_MS = 90 * DAY_MS;
/** A server that has not connected for this long has left. A club that closes for the winter has not. */
export const UNHEARD_MS = 365 * DAY_MS;
/** How many names one holder can have closed behind them at a time, so that nobody closes many by changing often. */
export const MAX_GIVEN_UP = 3;
export const MAX_NAMES = 20_000;

const Holder = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("server"), key: z.string() }),
  z.object({ kind: z.literal("account"), account: z.string() }),
]);
export type Holder = Readonly<z.infer<typeof Holder>>;
/** One text for one holder, to compare and to look up by. */
export const holderId = (holder: Holder): string => (holder.kind === "server" ? `server:${holder.key}` : `account:${holder.account}`);

const NameRow = z.object({
  name: z.string(),
  holder: Holder,
  since: z.number(),
  /** To the day. */
  seenAt: z.number(),
  givenUpAt: z.number().nullable(),
});
export type NameRow = Readonly<z.infer<typeof NameRow>>;
/** `guestSecret` makes the ids that owners' servers know guests by (guestIdFor). Lost, every guest is a new person there. */
const NamesFile = z.object({ version: z.literal(1), guestSecret: z.string(), names: z.array(NameRow) });

/** What the operator has taken offline. Written by scripts/names.ts and only read here, so the two never overwrite each other. */
const Offline = z.object({
  names: z.array(z.object({ name: z.string(), at: z.number(), note: z.string() })),
  /** Holders who may not have another name either. `name` is the one they had. */
  holders: z.array(z.object({ holder: Holder, name: z.string(), at: z.number(), note: z.string() })),
});
export type Offline = Readonly<z.infer<typeof Offline>>;
export const NOTHING_OFFLINE: Offline = { names: [], holders: [] };
export const readOffline = (path: string): Offline => readJsonFile(path, Offline, NOTHING_OFFLINE);

/**
 * The list as the running site reads it: again whenever scripts/names.ts has changed the file. Throws at
 * the start when it cannot be read, because going on without it would open every blocked name again.
 */
export function watchOffline(path: string): () => Offline {
  const stampNow = () => {
    const file = statSync(path, { throwIfNoEntry: false });
    return file ? `${file.ino} ${file.mtimeMs} ${file.size}` : "none";
  };
  const last = { stamp: stampNow(), offline: readOffline(path) };
  return () => {
    const stamp = stampNow();
    if (stamp === last.stamp) return last.offline;
    last.stamp = stamp;
    try {
      last.offline = readOffline(path);
    } catch (err) {
      // What was offline stays offline.
      console.error("the names taken offline could not be read:", err instanceof Error ? err.message : "unknown error");
    }
    return last.offline;
  };
}

/** The list with this name on it, and its owner too if they may not have another. A sentence says why not. */
export function takenOffline(asked: {
  readonly offline: Offline;
  readonly names: readonly NameRow[];
  readonly name: string;
  readonly owner: boolean;
  readonly note: string;
  readonly at: number;
}): Offline | string {
  const { offline, names, name, owner, note, at } = asked;
  const row = names.find((r) => r.name === name);
  if (!row && nameProblem(name) !== null) return `${name || "This"} is no name.`;
  if (note.trim() === "") return "Write down why, with --note. Only you see it.";
  if (owner && !row) return `Nobody has the name ${name}, so there is no owner to block.`;
  const { names: others, holders } = takenOnline(offline, name) ?? offline;
  return {
    names: [...others, { name, at, note }],
    holders: owner && row ? [...holders, { holder: row.holder, name, at, note }] : holders,
  };
}

/** Neither the name nor the owner who had it is on the list any more. Null when neither was. */
export function takenOnline(offline: Offline, name: string): Offline | null {
  const next: Offline = { names: offline.names.filter((o) => o.name !== name), holders: offline.holders.filter((o) => o.name !== name) };
  return next.names.length === offline.names.length && next.holders.length === offline.holders.length ? null : next;
}

export const readNames = (path: string): readonly NameRow[] => readJsonFile(path, NamesFile, { version: 1, guestSecret: "", names: [] }).names;

export const REFUSED_NAME = {
  bad: "This cannot be a name. It has 3 to 30 characters: a to z, digits and single hyphens in between. Some names are reserved.",
  taken: "This name is not available. Choose another.",
  offline: "delt.at has taken this name offline.",
  blocked: "delt.at does not lend you a name any more.",
  changed_often: `You have given up ${MAX_GIVEN_UP} names in the last 90 days. Take one of them back, or wait.`,
  too_many: "Too many new names were chosen from your address today. Try again tomorrow.",
  full: "No new names can be given out right now.",
} as const;
export type NameRefusal = keyof typeof REFUSED_NAME;
export type Claimed = { readonly ok: true; readonly name: string } | { readonly ok: false; readonly why: NameRefusal };
const no = (why: NameRefusal) => ({ ok: false, why }) as const;

export interface NameRegistry {
  readonly guestSecret: string;
  /** Who has this name now. Undefined when nobody does, when it was given up, and while it is offline. */
  holderOf(name: string): Holder | undefined;
  /** The name this holder has now, offline or not. */
  nameOf(holder: Holder): string | undefined;
  /** Why this holder's name cannot be used, or null. */
  offlineFor(holder: Holder): "offline" | "blocked" | null;
  /**
   * The holder's name from now on is `wanted`. The one they had is given up in the same step, and only
   * when they get the new one. `mayBeNew` is asked last, and only for a name they did not have before.
   */
  claim(holder: Holder, wanted: string, mayBeNew: () => boolean): Claimed;
  /** These holders are here now. All in one call, because each call can write the whole file. */
  seen(holders: readonly Holder[]): void;
}

export function openNameRegistry(opts: {
  readonly path: string;
  readonly offline: () => Offline;
  /** Accounts move to another id when the sign-in provider changes (identity-links.ts). */
  readonly canonicalAccount?: (account: string) => string;
  readonly now?: () => number;
}): NameRegistry {
  const { path, offline, canonicalAccount = (account) => account, now = Date.now } = opts;
  const stored = readJsonFile(path, NamesFile, { version: 1, guestSecret: randomBytes(32).toString("base64url"), names: [] });
  const { guestSecret } = stored;
  const canonical = (holder: Holder): Holder => (holder.kind === "account" ? { ...holder, account: canonicalAccount(holder.account) } : holder);
  /** Looked up for every server on the line every second, so never by going through all names. */
  const indexed = (all: readonly NameRow[]) => ({ rows: new Map(all.map((r) => [r.name, r])), byHolder: Map.groupBy(all, (r) => holderId(r.holder)) });
  const at = indexed(stored.names.map((r) => ({ ...r, holder: canonical(r.holder) })));

  // The file first: a name that is not on disk must not look like somebody's.
  const save = (changed: readonly NameRow[], gone: readonly string[] = []): void => {
    const next = new Map(at.rows);
    gone.forEach((name) => next.delete(name));
    changed.forEach((row) => next.set(row.name, row));
    writeJsonFile(path, { version: 1, guestSecret, names: [...next.values()] });
    Object.assign(at, indexed([...next.values()]));
  };
  const isHeld = (row: NameRow) => row.givenUpAt === null;
  /** Nobody's any more: given up long ago, or its server has left. An account does not have to come by to keep its name. */
  const isFree = (row: NameRow) => (row.givenUpAt === null ? row.holder.kind === "server" && row.seenAt + UNHEARD_MS <= now() : row.givenUpAt + GIVEN_UP_CLOSED_MS <= now());
  const by = (holder: Holder) => at.byHolder.get(holderId(holder)) ?? [];
  const current = (holder: Holder) => by(holder).find(isHeld);
  const listed = (list: Offline) => ({ list, names: new Set(list.names.map((o) => o.name)), holders: new Set(list.holders.map((o) => holderId(canonical(o.holder)))) });
  const known = { offline: listed(offline()) };
  const offlineNow = () => {
    const list = offline();
    if (list !== known.offline.list) known.offline = listed(list);
    return known.offline;
  };
  const isOffline = (name: string) => offlineNow().names.has(name);
  const isBlocked = (holder: Holder) => offlineNow().holders.has(holderId(holder));

  if (stored.names.length === 0) save([]);

  return {
    guestSecret,
    holderOf(name) {
      const row = at.rows.get(name);
      return row && isHeld(row) && !isOffline(name) && !isBlocked(row.holder) ? row.holder : undefined;
    },
    nameOf: (holder) => current(holder)?.name,
    offlineFor(holder) {
      if (isBlocked(holder)) return "blocked";
      const row = current(holder);
      return row && isOffline(row.name) ? "offline" : null;
    },
    claim(holder, wanted, mayBeNew) {
      if (isBlocked(holder)) return no("blocked");
      const had = current(holder);
      if (had?.name === wanted) return isOffline(wanted) ? no("offline") : { ok: true, name: wanted };
      if (nameProblem(wanted) !== null) return no("bad");
      const row = at.rows.get(wanted);
      const theirs = row !== undefined && holderId(row.holder) === holderId(holder);
      if (isOffline(wanted) || (row && !theirs && !isFree(row))) return no("taken");
      const closed = by(holder).filter((r) => !isHeld(r) && !isFree(r) && r.name !== wanted);
      if (had && closed.length >= MAX_GIVEN_UP) return no("changed_often");
      const free = [...at.rows.values()].filter(isFree).map((r) => r.name);
      if (!theirs && at.rows.size - free.length >= MAX_NAMES) return no("full");
      if (!theirs && !mayBeNew()) return no("too_many");
      const since = now();
      save([...(had ? [{ ...had, givenUpAt: since }] : []), { name: wanted, holder, since, seenAt: since, givenUpAt: null }], free);
      return { ok: true, name: wanted };
    },
    seen(holders) {
      const here = holders.flatMap((h) => current(h) ?? []).filter((r) => r.seenAt + DAY_MS <= now());
      if (here.length > 0) save(here.map((r) => ({ ...r, seenAt: now() })));
    },
  };
}
