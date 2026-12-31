import type { SigningKey } from "./network-publish";
import { REFUSED_NAME } from "./name-registry";
import {
  ALIVE_EVERY_MS,
  FromSite,
  MAX_ASK_BYTES,
  MAX_OPEN_ASKS,
  NAMES_PATH,
  REFUSED_LINE,
  VERSION,
  readJson,
  signProof,
  versionOf,
  type AnyAnswer,
  type Ask,
  type FromServer,
  type Proof,
} from "./name-wire";

// The owner's side of a name: this server calls delt.at and stays on the line, so it needs no domain, no
// certificate and no open port. Guests' questions come in over the line this server opened, and there is
// no other way in for them.

export type LinkState =
  | { readonly kind: "connecting" }
  | { readonly kind: "open"; readonly name: string; readonly address: string }
  | { readonly kind: "refused"; readonly why: string };

const REFUSALS: Readonly<Record<string, string>> = { ...REFUSED_NAME, ...REFUSED_LINE };
const sentenceFor = (why: string) => REFUSALS[why] ?? `delt.at refused: ${why}`;

const CONNECT_MS = 15_000;
const FIRST_PAUSE_MS = 1_000;
const LONGEST_PAUSE_MS = 60_000;

/** Up to a minute, and never the same for everybody: after delt.at restarts, all servers call at once. */
export const pauseBefore = (attempt: number, random = Math.random): number =>
  Math.min(LONGEST_PAUSE_MS, FIRST_PAUSE_MS * 2 ** attempt) * (0.5 + random() / 2);

/** Only delt.at itself can have written this, but it is shown as a link, so it has to lead there. */
const leadsTo = (site: string, address: string): boolean => {
  const [host, at] = [new URL(site).hostname, new URL(address).hostname];
  return at === host || at.endsWith(`.${host}`);
};

type Ended = { readonly kind: "refused"; readonly why: string } | { readonly kind: "gone"; readonly wasOpen: boolean };

interface Call {
  readonly site: string;
  readonly key: SigningKey;
  readonly want: Proof["want"];
  readonly name: string;
  readonly onOpen: (open: Extract<LinkState, { kind: "open" }>) => void;
  readonly onAsk: (ask: Ask, reply: (message: FromServer) => boolean, id: number) => void;
  readonly quietMs: number;
}

/** One connection, from calling until it ends. Never rejects. */
function call({ site, key, want, name, onOpen, onAsk, quietMs }: Call): { readonly ended: Promise<Ended>; hangUp(): void } {
  const url = new URL(NAMES_PATH, site);
  url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
  const socket = new WebSocket(url);
  const line: { heardAt: number; open: boolean } = { heardAt: Date.now(), open: false };
  const { promise: ended, resolve } = Promise.withResolvers<Ended>();
  const end = (how: Ended) => {
    clearInterval(quiet);
    resolve(how);
    socket.close();
  };
  const gone = () => end({ kind: "gone", wasOpen: line.open });
  // A laptop that slept, or a network that changed, leaves a line that looks open and is not.
  const quiet = setInterval(() => {
    if (Date.now() - line.heardAt > (line.open ? quietMs : CONNECT_MS)) gone();
  }, 1_000);
  const send = (message: FromServer): boolean => {
    if (socket.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(message));
    return true;
  };
  socket.onclose = gone;
  socket.onerror = gone;
  socket.onmessage = ({ data }) => {
    line.heardAt = Date.now();
    if (typeof data !== "string" || data.length > MAX_ASK_BYTES) return gone();
    const message = readJson(data);
    if (versionOf(message) !== VERSION) return end({ kind: "refused", why: "version" });
    const said = FromSite.safeParse(message).data;
    switch (said?.type) {
      case "prove":
        void signProof(key, { at: new URL(site).origin, nonce: said.nonce, want, name }).then((proof) => send({ v: VERSION, type: "claim", key: key.x, proof }), gone);
        return;
      case "open":
        if (!leadsTo(site, said.address)) return gone();
        line.open = true;
        return onOpen({ kind: "open", name: said.name, address: said.address });
      case "refused":
        return end({ kind: "refused", why: said.why });
      case "ask":
        return line.open ? onAsk(said.ask, send, said.id) : gone();
      default:
        // A question this version cannot read. Without an answer delt.at takes it for lost.
        return;
    }
  };
  return { ended, hangUp: gone };
}

export interface NameLink {
  state(): LinkState;
  stop(): void;
}

export function startNameLink(deps: {
  /** Whose name it is part of, e.g. https://delt.at. */
  readonly site: string;
  /** Wanted when this server has none yet. After that delt.at knows which one it has. */
  readonly name: string;
  readonly key: SigningKey;
  readonly answer: (ask: Ask) => Promise<AnyAnswer>;
  readonly pause?: typeof pauseBefore;
  readonly quietMs?: number;
  readonly log?: (line: string) => void;
}): NameLink {
  const { site, name, key, answer, pause = pauseBefore, quietMs = 3 * ALIVE_EVERY_MS, log = console.log } = deps;
  const now: { state: LinkState; stopped: boolean; working: number; hangUp: () => void } = { state: { kind: "connecting" }, stopped: false, working: 0, hangUp: () => {} };

  const show = (state: LinkState) => {
    const text = state.kind === "open" ? `people book at ${state.address}` : state.kind === "refused" ? sentenceFor(state.why) : "not connected, trying again";
    if (JSON.stringify(state) !== JSON.stringify(now.state)) log(`name: ${text}`);
    now.state = state;
  };

  const onAsk: Call["onAsk"] = (ask, reply, id) => {
    if (now.working >= MAX_OPEN_ASKS) return void reply({ v: VERSION, type: "failed", id });
    now.working += 1;
    void answer(ask)
      .then((said) => {
        if (reply({ v: VERSION, type: "answer", id, answer: said })) return;
        // The line broke before anybody heard of this hold, so nobody can book it or give it back.
        const held = said !== null && "ok" in said && said.ok && ask.kind === "hold" && said.value && "holdId" in said.value ? said.value.holdId : null;
        if (ask.kind === "hold" && held) return answer({ kind: "release", id: ask.ids[0] ?? "", holdId: held });
      })
      .catch((err: unknown) => {
        console.error(`a question from ${site} (${ask.kind}) could not be answered:`, err instanceof Error ? err.message : "unknown error");
        reply({ v: VERSION, type: "failed", id });
      })
      .finally(() => (now.working -= 1));
  };

  void (async () => {
    for (let attempt = 0; !now.stopped; attempt += 1) {
      const { ended, hangUp } = call({ site, key, want: "serve", name, onOpen: show, onAsk, quietMs });
      now.hangUp = hangUp;
      const how = await ended;
      if (now.stopped) return;
      if (how.kind === "gone" && how.wasOpen) attempt = 0;
      show(how.kind === "refused" ? { kind: "refused", why: how.why } : { kind: "connecting" });
      // Another refusal is likely, so there is no hurry. It is asked again because the reason can go away.
      const ms = how.kind === "refused" ? pause(Number.MAX_SAFE_INTEGER) : pause(attempt);
      await new Promise((resolve) => setTimeout(resolve, ms));
    }
  })();

  return {
    state: () => now.state,
    stop() {
      now.stopped = true;
      now.hangUp();
    },
  };
}

export type Changed = { readonly ok: true; readonly name: string; readonly address: string } | { readonly ok: false; readonly error: string };

/** Take this name, or change to it. What this server had before is given up only when that worked. */
export async function changeName(deps: { readonly site: string; readonly key: SigningKey; readonly name: string }): Promise<Changed> {
  const got: { open: Extract<LinkState, { kind: "open" }> | null } = { open: null };
  const { ended } = call({ ...deps, want: "change", onOpen: (open) => (got.open = open), onAsk: () => {}, quietMs: CONNECT_MS });
  const how = await ended;
  if (got.open) return { ok: true, name: got.open.name, address: got.open.address };
  return { ok: false, error: how.kind === "refused" ? sentenceFor(how.why) : `${deps.site} could not be reached, so nothing was changed. Try again later.` };
}
