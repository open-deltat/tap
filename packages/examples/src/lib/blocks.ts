import { z } from "zod";
import { written } from "./book-held";
import { listFile, type StoreFile } from "./move-files";
import { sharedRows } from "./shared-rows";
import { LIMITS, NO_LIMIT, type SiteLimits } from "./site-limits";

// Who may not hold, book, create, bring over or ask for anything for a while, and until when.
//
// Whoever is too fast is blocked for a moment, and each time it happens again for twice as long
// (site-limits.ts has the numbers). Having as many bookings as one can have is not being too fast, and
// blocks nobody. Whoever runs the site can also block an account by hand (demo/scripts/blocks.ts).
//
// What somebody has already stays theirs: they see it, cancel it and take it along.

/** Offices and phone networks share one address, so an address stands for many people and an account for one. */
export type Who = { readonly kind: "account" | "address"; readonly id: string };

const Block = z.object({
  /** What it is found by, from `keyOf`. */
  key: z.string(),
  kind: z.enum(["account", "address"]),
  id: z.string(),
  /** How many blocks in a row, which is how long the next one is. */
  count: z.number(),
  /** Null: until somebody lifts it. */
  until: z.number().nullable(),
  /** Set by whoever runs the site, for themselves. Null for one that came by itself. */
  note: z.string().nullable(),
});
export type Block = Readonly<z.infer<typeof Block>>;

type Numbers = Pick<SiteLimits, "blockFirstSeconds" | "blockLongestHours" | "blockQuietHours" | "blockAddressHours">;

export interface Blocks {
  /** What somebody who is blocked reads, or null. */
  why(who: Who): string | null;
  /** They were too fast. Blocks them, unless they are already: asking again makes no block longer. Null where nobody is blocked for it. */
  tooFast(who: Who): string | null;
  /** By hand. `until` null: until it is lifted. */
  block(account: string, until: number | null, note: string): void;
  /** Lift it, and forget how often there was one. False when there is none. */
  unblock(id: string): boolean;
  /** Those that hold now. */
  list(): Block[];
  /** Forget everybody who was quiet for long enough. */
  sweep(): void;
}

/** Losing it lets people book again a little early, which is no reason for a site not to start. */
export const blocksFile: StoreFile = { ...listFile("blocks", "key"), mayBeLost: true };

const SECOND_MS = 1_000;
const HOUR_MS = 3_600_000;
const keyOf = ({ kind, id }: Who): string => `${kind} ${id}`;
const isOn = ({ until }: Block, now: number): boolean => until === null || now < until;

/** An address is kept only as long as its next block could still be longer because of this one, and that is no longer than its longest block. */
const quietMs = (kind: Who["kind"], n: Numbers): number => HOUR_MS * (kind === "address" ? Math.min(n.blockAddressHours, n.blockQuietHours) : n.blockQuietHours);
const longestMs = (kind: Who["kind"], n: Numbers): number => HOUR_MS * (kind === "address" ? Math.min(n.blockAddressHours, n.blockLongestHours) : n.blockLongestHours);
const isForgotten = (block: Block, now: number, n: Numbers): boolean => block.until !== null && now >= block.until + quietMs(block.kind, n);

/** The one step a block takes by itself. */
export function nextBlock(who: Who, before: Block | undefined, now: number, n: Numbers): Block {
  if (before && isOn(before, now)) return before;
  const count = before && !isForgotten(before, now, n) ? before.count + 1 : 1;
  return { key: keyOf(who), ...who, count, until: now + Math.min(n.blockFirstSeconds * SECOND_MS * 2 ** (count - 1), longestMs(who.kind, n)), note: null };
}

const counted = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? "" : "s"}`;
const DAY = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeStyle: "short", timeZone: "UTC" });

/** For how long, as somebody reads it who may be in any time zone. */
function howLong(until: number, now: number): string {
  const seconds = Math.max(1, Math.ceil((until - now) / SECOND_MS));
  if (seconds < 60) return `for the next ${counted(seconds, "second")}`;
  if (seconds <= 5_400) return `for the next ${counted(Math.ceil(seconds / 60), "minute")}`;
  return `until ${DAY.format(until)} UTC`;
}

/** `contact`: where to write, in the middle of a sentence. */
export function blockedText({ kind, until, note }: Block, now: number, contact: string): string {
  const time = until === null ? "" : ` ${howLong(until, now)}`;
  const mistake = `write to ${contact} if that is a mistake.`;
  if (kind === "address") return `That was too much at once from your internet connection, so nobody can book from there without an account${time}; ${mistake}`;
  return note === null ? `That was too much at once, so you cannot book or set anything up here${time}; ${mistake}` : `Your account cannot book or set anything up here${time}; ${mistake}`;
}

export function openBlocks(
  path: string,
  opts: {
    readonly contact: () => string;
    /** Whether the address of a request is the visitor's own. Where it is not, everybody has the same, and one block would stop them all. */
    readonly knowsAddresses: () => boolean;
    readonly now?: () => number;
    readonly limits?: Numbers;
  }
): Blocks {
  const now = opts.now ?? Date.now;
  const limits = opts.limits ?? LIMITS;
  const rows = sharedRows(path, blocksFile, (found) => new Map(found.flatMap(([key, row]) => {
    const { success, data } = Block.safeParse(row);
    return success ? [[key, data]] : [];
  })));
  const counts = ({ kind }: Pick<Who, "kind">): boolean => kind === "account" || opts.knowsAddresses();
  const on = (who: Who): Block | null => {
    const block = counts(who) ? rows.now().get(keyOf(who)) : undefined;
    return block && isOn(block, now()) ? block : null;
  };
  const why = (who: Who): string | null => {
    const block = on(who);
    return block && blockedText(block, now(), opts.contact());
  };

  return {
    why,
    tooFast(who) {
      if (!counts(who) || limits.blockFirstSeconds >= NO_LIMIT) return null;
      if (!on(who)) {
        const next = nextBlock(who, rows.now().get(keyOf(who)), now(), limits);
        const put = [[next.key, next]] as const;
        // With a full disk it holds in memory, until the site starts again.
        if (written("A block", () => rows.change(put)) === "not_written") rows.remember(put);
      }
      return why(who);
    },
    block(account, until, note) {
      const who = { kind: "account", id: account } as const;
      const key = keyOf(who);
      rows.change([[key, { key, ...who, count: rows.now().get(key)?.count ?? 1, until, note }]]);
    },
    unblock(id) {
      const theirs = [...rows.now().values()].filter((b) => b.id === id);
      rows.change([], theirs.map((b) => b.key));
      return theirs.some((b) => isOn(b, now()));
    },
    list: () => [...rows.now().values()].filter((b) => isOn(b, now())),
    sweep: () => rows.change([], [...rows.now().values()].filter((b) => isForgotten(b, now(), limits)).map((b) => b.key)),
  };
}
