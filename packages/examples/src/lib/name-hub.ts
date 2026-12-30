import { createHmac, randomBytes } from "node:crypto";
import { holderId, type Holder, type NameRegistry } from "./name-registry";
import {
  ALIVE_EVERY_MS,
  FromServer,
  MAX_ANSWER_BYTES,
  MAX_OPEN_ASKS,
  VERSION,
  readAnswer,
  readJson,
  readProof,
  versionOf,
  type Ask,
  type AskKind,
  type FromSite,
  type LineRefusal,
  type Read,
} from "./name-wire";
import { createRateLimiter } from "./rate-limit";

// delt.at's side of the names: people's own servers call in and stay on the line, and what a guest does
// on the page of a name is asked over it. Nothing about a booking is kept here. The server that has the
// calendar is the only place where a time is held or booked, so when it is not on the line nothing can be.
//
// A server on the line can be slow, broken or hostile. It is asked a bounded number of questions, each
// for a bounded time, may only answer what it was asked, and is read only so much a minute. Whoever
// breaks that is cut off, and no other name notices.

export interface Line {
  send(text: string): void;
  /** Once what was sent has left. */
  close(): void;
  terminate(): void;
}

export type Reply<T> =
  | { readonly ok: true; readonly value: T }
  /** `unavailable`: nobody has this name, or it is offline. `away`: its server is not on the line. `busy`: too much at once. None of these was asked. `lost`: it was asked, and nobody knows what came of it. */
  | { readonly ok: false; readonly why: "unavailable" | "away" | "busy" | "lost" };

export interface NameHub {
  readonly names: NameRegistry;
  addressOf(name: string): string;
  /** A new connection from this address (`addressBlock`). */
  accept(line: Line, from: string): { said(text: string): void; gone(): void };
  ask<A extends Ask>(name: string, ask: A): Promise<Reply<Read<A["kind"]>>>;
  /** Asks once more when the first answer got lost: the same hold is never booked twice, and the second answer tells. */
  book(name: string, ask: Extract<Ask, { kind: "book" }>): Promise<Reply<Read<"book">>>;
  /** Who this account is on the server behind the name. Another server gets another id, so two owners cannot compare. */
  guestOf(name: string, account: string): string | null;
  stop(): void;
}

export interface HubLimits {
  readonly lines: number;
  readonly linesPerAddress: number;
  readonly newNamesPerAddressADay: number;
  readonly claimsPerAddressAnHour: number;
  readonly bytesAMinute: number;
  readonly proveMs: number;
  readonly aliveEveryMs: number;
  readonly backWithinMs: number;
  readonly answerMs: Readonly<Record<AskKind, number>>;
}
export const HUB_LIMITS: HubLimits = {
  lines: 2_000,
  linesPerAddress: 10,
  newNamesPerAddressADay: 5,
  claimsPerAddressAnHour: 300,
  bytesAMinute: 10_000_000,
  proveMs: 10_000,
  aliveEveryMs: ALIVE_EVERY_MS,
  backWithinMs: 12_000,
  answerMs: { alive: 10_000, home: 6_000, calendar: 6_000, open: 6_000, day: 6_000, hold: 8_000, book: 10_000, release: 5_000, mine: 8_000, cancel: 10_000 },
};

/** Before a second server with the same key may take the line, the first gets this long to say that it is still there. */
const STILL_THERE_MS = 3_000;
const OFFLINE_CHECK_MS = 1_000;
/** Many people looking at one page ask the same. An answer serves all of them for this long. */
const SAME_ANSWER_MS = 1_000;
const READS: readonly AskKind[] = ["home", "calendar", "open", "day"];
const HOUR_MS = 3_600_000;
const MAX_CLAIM_LENGTH = 4_000;

type ServerHolder = Extract<Holder, { kind: "server" }>;
interface Waiting {
  readonly ask: Ask;
  /** Undefined for no answer. */
  readonly settle: (raw: unknown) => void;
}
interface Serving {
  readonly line: Line;
  readonly holder: ServerHolder;
  readonly open: Map<number, Waiting>;
  /** Asked, given up on, and still allowed to be answered. */
  readonly late: Map<number, Ask>;
  asked: number;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createNameHub(deps: {
  readonly names: NameRegistry;
  /** What servers have to have signed, e.g. https://delt.at. */
  readonly at: string;
  readonly addressOf: (name: string) => string;
  readonly limits?: Partial<HubLimits>;
  readonly now?: () => number;
}): NameHub {
  const { names, at, addressOf, now = Date.now } = deps;
  const limits = { ...HUB_LIMITS, ...deps.limits };
  const serving = new Map<string, Serving>();
  const lines = new Map<Line, string>();
  const newNames = createRateLimiter({ limit: limits.newNamesPerAddressADay, windowMs: 24 * HOUR_MS, now });
  const claims = createRateLimiter({ limit: limits.claimsPerAddressAnHour, windowMs: HOUR_MS, now });
  const bytes = createRateLimiter({ limit: limits.bytesAMinute, windowMs: 60_000, now });
  const reading = new Map<string, Promise<Reply<unknown>>>();

  const say = (line: Line, message: FromSite) => {
    try {
      line.send(JSON.stringify(message));
    } catch {
      line.terminate();
    }
  };
  const refuse = (line: Line, why: LineRefusal) => {
    say(line, { v: VERSION, type: "refused", why });
    line.close();
  };

  /** Off the line. Whoever waits for an answer learns that there will be none. */
  function drop(from: Serving): void {
    if (serving.get(holderId(from.holder)) === from) serving.delete(holderId(from.holder));
    const waiting = [...from.open.values()];
    from.open.clear();
    waiting.forEach((w) => w.settle(undefined));
  }
  const cut = (from: Serving) => {
    drop(from);
    from.line.terminate();
  };

  function put(to: Serving, ask: Ask, ms: number): Promise<unknown> {
    return new Promise((resolve) => {
      const id = (to.asked += 1);
      const timer = setTimeout(() => {
        to.open.delete(id);
        to.late.set(id, ask);
        resolve(undefined);
        if (to.late.size >= MAX_OPEN_ASKS) cut(to);
      }, ms);
      const settle = (raw: unknown) => {
        clearTimeout(timer);
        resolve(raw);
      };
      to.open.set(id, { ask, settle });
      say(to.line, { v: VERSION, type: "ask", id, ask });
    });
  }

  async function askHolder<A extends Ask>(holder: Holder, ask: A): Promise<Reply<Read<A["kind"]>>> {
    const to = serving.get(holderId(holder));
    if (!to) return { ok: false, why: "away" };
    if (to.open.size >= MAX_OPEN_ASKS) return { ok: false, why: "busy" };
    const value = readAnswer(ask, await put(to, ask, limits.answerMs[ask.kind]), now());
    return value === undefined ? { ok: false, why: "lost" } : { ok: true, value };
  }

  function hear(from: Serving, text: string): void {
    // Counted for the server and not for the line, so that calling in again starts nothing anew.
    if (text.length > MAX_ANSWER_BYTES || !bytes.check(from.holder.key, text.length).allowed) return cut(from);
    const { data } = FromServer.safeParse(readJson(text));
    if (!data || data.type === "claim") return cut(from);
    const { id } = data;
    const raw = data.type === "answer" ? data.answer : undefined;
    const waiting = from.open.get(id);
    if (waiting) {
      from.open.delete(id);
      return waiting.settle(raw);
    }
    const ask = from.late.get(id);
    if (!ask || !from.late.delete(id)) return cut(from);
    // Whoever asked for this hold was told that it did not work, so nobody will ever book it or give it back.
    const held = ask.kind === "hold" ? readAnswer(ask, raw, now()) : undefined;
    if (ask.kind === "hold" && held?.ok) void put(from, { kind: "release", id: ask.ids[0] ?? "", holdId: held.value.holdId }, limits.answerMs.release);
  }

  /** On the line now, or the reason why not. */
  async function comeIn(line: Line, holder: ServerHolder, wish: string, from: string): Promise<Serving | LineRefusal> {
    const before = serving.get(holderId(holder));
    if (before) {
      const there = await put(before, { kind: "alive" }, STILL_THERE_MS);
      if (there !== undefined) return "in_use";
      if (serving.get(holderId(holder)) === before) cut(before);
      // While this one waited, another came in.
      if (serving.has(holderId(holder))) return "in_use";
    }
    if (!lines.has(line)) return "crowded";
    const offline = names.offlineFor(holder);
    if (offline) return offline;
    const claimed = names.claim(holder, names.nameOf(holder) ?? wish, () => newNames.check(from).allowed);
    if (!claimed.ok) return claimed.why;
    const here: Serving = { line, holder, open: new Map(), late: new Map(), asked: 0 };
    serving.set(holderId(holder), here);
    say(line, { v: VERSION, type: "open", name: claimed.name, address: addressOf(claimed.name) });
    return here;
  }

  /** The holder's name from now on, said to whoever asked and to their server if it is on the line. The line stays: only its name changed. */
  function change(line: Line, holder: ServerHolder, wanted: string, from: string): void {
    const claimed = names.claim(holder, wanted, () => newNames.check(from).allowed);
    if (!claimed.ok) return refuse(line, claimed.why);
    const open: FromSite = { v: VERSION, type: "open", name: claimed.name, address: addressOf(claimed.name) };
    const onLine = serving.get(holderId(holder));
    if (onLine) say(onLine.line, open);
    say(line, open);
    line.close();
  }

  const heartbeat = setInterval(() => {
    names.seen([...serving.values()].map((s) => s.holder));
    for (const s of serving.values()) {
      void put(s, { kind: "alive" }, Math.min(limits.answerMs.alive, limits.aliveEveryMs)).then((answer) => {
        if (answer === undefined && serving.get(holderId(s.holder)) === s) cut(s);
      });
    }
  }, limits.aliveEveryMs);
  const offlineCheck = setInterval(() => {
    for (const s of [...serving.values()]) {
      const why = names.offlineFor(s.holder);
      if (!why) continue;
      drop(s);
      refuse(s.line, why);
    }
  }, OFFLINE_CHECK_MS);

  return {
    names,
    addressOf,

    accept(line, from) {
      const nonce = randomBytes(32).toString("base64url");
      const stage: { now: "proving" | "checking" | Serving } = { now: "proving" };
      const here = [...lines.values()].filter((address) => address === from).length;
      if (lines.size >= limits.lines || here >= limits.linesPerAddress) {
        refuse(line, "crowded");
        return { said: () => {}, gone: () => {} };
      }
      lines.set(line, from);
      const tooSlow = setTimeout(() => line.terminate(), limits.proveMs);

      const claim = async (text: string): Promise<void> => {
        const message = readJson(text);
        if (versionOf(message) !== VERSION) return refuse(line, "version");
        const { data } = FromServer.safeParse(message);
        if (data?.type !== "claim") return refuse(line, "proof");
        if (!claims.check(from).allowed) return refuse(line, "crowded");
        const proof = await readProof(data.proof, data.key);
        if (!proof || proof.at !== at || proof.nonce !== nonce) return refuse(line, "proof");
        const holder: ServerHolder = { kind: "server", key: data.key };
        if (proof.want === "change") return change(line, holder, proof.name, from);
        const came = await comeIn(line, holder, proof.name, from);
        if (typeof came === "string") return refuse(line, came);
        stage.now = came;
      };

      say(line, { v: VERSION, type: "prove", nonce });
      return {
        said(text) {
          if (typeof stage.now === "object") return hear(stage.now, text);
          // One message, then silence until it is answered.
          if (stage.now !== "proving" || text.length > MAX_CLAIM_LENGTH) return line.terminate();
          stage.now = "checking";
          clearTimeout(tooSlow);
          claim(text).catch((err: unknown) => {
            console.error("a name could not be claimed:", err instanceof Error ? err.message : "unknown error");
            refuse(line, "full");
          });
        },
        gone() {
          clearTimeout(tooSlow);
          lines.delete(line);
          if (typeof stage.now === "object") drop(stage.now);
        },
      };
    },

    async ask<A extends Ask>(name: string, ask: A): Promise<Reply<Read<A["kind"]>>> {
      const holder = names.holderOf(name);
      if (!holder) return { ok: false, why: "unavailable" };
      const theirs = `${holderId(holder)} `;
      if (!READS.includes(ask.kind)) {
        const reply = await askHolder(holder, ask);
        // What was read before this changed something is old.
        [...reading.keys()].filter((key) => key.startsWith(theirs)).forEach((key) => reading.delete(key));
        return reply;
      }
      const key = `${theirs}${JSON.stringify(ask)}`;
      const running = reading.get(key);
      // Under this key there is only ever the answer to this question.
      if (running) return running as Promise<Reply<Read<A["kind"]>>>;
      const reply = askHolder(holder, ask);
      reading.set(key, reply);
      const forget = () => {
        if (reading.get(key) === reply) reading.delete(key);
      };
      void reply.then((r) => (r.ok ? setTimeout(forget, SAME_ANSWER_MS) : forget()));
      return reply;
    },

    async book(name, ask) {
      const holder = names.holderOf(name);
      if (!holder) return { ok: false, why: "unavailable" };
      const first = await askHolder(holder, ask);
      if (first.ok || first.why !== "lost") return first;
      for (const until = now() + limits.backWithinMs; now() < until && !serving.has(holderId(holder)); ) await wait(100);
      const second = await askHolder(holder, ask);
      // Not asked again, so the first question is still the one nobody can answer.
      return second.ok ? second : { ok: false, why: "lost" };
    },

    guestOf(name, account) {
      const holder = names.holderOf(name);
      return holder?.kind === "server" ? createHmac("sha256", names.guestSecret).update(JSON.stringify([holder.key, account])).digest("base64url") : null;
    },

    stop() {
      clearInterval(heartbeat);
      clearInterval(offlineCheck);
      [...lines.keys()].forEach((line) => line.terminate());
    },
  };
}
