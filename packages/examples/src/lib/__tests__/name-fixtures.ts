import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNameHub, type HubLimits, type NameHub } from "../name-hub";
import { startNameLink } from "../name-link";
import { NOTHING_OFFLINE, openNameRegistry, type Offline } from "../name-registry";
import type { SigningKey } from "../network-publish";
import { NAMES_PATH, VERSION, signProof, type AnyAnswer, type Ask, type FromServer, type FromSite } from "../name-wire";

// delt.at's side of the names on a real local socket, and people's servers that behave, or do not.

const dir = mkdtempSync(join(tmpdir(), "name-hub-"));
const made = { files: 0 };
const file = (what: string) => join(dir, `${what}-${(made.files += 1)}.json`);

/** As openSigningKey makes them, without the wait. */
export function newKey(): SigningKey {
  const { x = "", d = "" } = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
  return { kty: "OKP", crv: "Ed25519", kid: "test", x, d };
}

export async function until(what: () => boolean, ms = 4_000): Promise<void> {
  for (const end = Date.now() + ms; !what(); ) {
    if (Date.now() > end) throw new Error("it never happened");
    await Bun.sleep(5);
  }
}

export interface Site {
  readonly url: string;
  hub(): NameHub;
  offline: Offline;
  /** delt.at goes down and comes back at the same address, with what is on its disk. */
  restart(whileDown?: () => Promise<void>): Promise<void>;
  /** Break every connection without a word. */
  breakLines(): void;
  stop(): void;
}

export function startSite(limits: Partial<HubLimits> = {}): Site {
  const path = file("names");
  const state: { offline: Offline } = { offline: NOTHING_OFFLINE };
  const run = (port: number) => {
    const at = { hub: undefined as NameHub | undefined };
    const server = Bun.serve<ReturnType<NameHub["accept"]> | null, never>({
      port,
      hostname: "localhost",
      fetch: (req, self) => (new URL(req.url).pathname === NAMES_PATH && self.upgrade(req, { data: null }) ? undefined : new Response("no", { status: 404 })),
      websocket: {
        maxPayloadLength: 600_000,
        open(ws) {
          ws.data = at.hub?.accept({ send: (text) => void ws.send(text), close: () => ws.close(), terminate: () => ws.terminate() }, "here") ?? null;
        },
        message: (ws, text) => ws.data?.said(String(text)),
        close: (ws) => ws.data?.gone(),
      },
    });
    const url = `http://localhost:${server.port}`;
    at.hub = createNameHub({ names: openNameRegistry({ path, offline: () => state.offline }), at: url, addressOf: (name) => `${url}/at/${name}`, limits });
    return { server, hub: at.hub, url, port: server.port ?? port };
  };
  const now = { running: run(0) };
  const stop = () => {
    now.running.hub.stop();
    void now.running.server.stop(true);
  };
  return {
    url: now.running.url,
    hub: () => now.running.hub,
    get offline() {
      return state.offline;
    },
    set offline(offline) {
      state.offline = offline;
    },
    async restart(whileDown) {
      stop();
      await whileDown?.();
      await Bun.sleep(50);
      now.running = run(now.running.port);
    },
    breakLines() {
      const { port, hub } = now.running;
      void now.running.server.stop(true);
      hub.stop();
      now.running = run(port);
    },
    stop,
  };
}

/** Somebody's server that does everything right, and answers with `answer`. */
export function owner(site: Site, name: string, answer: (ask: Ask) => AnyAnswer | Promise<AnyAnswer> = () => null, key = newKey(), quietMs = 60_000) {
  const said: string[] = [];
  const link = startNameLink({ site: site.url, name, key, answer: async (ask) => answer(ask), pause: () => 30, quietMs, log: (line) => said.push(line) });
  return { ...link, key, said, open: () => until(() => link.state().kind === "open") };
}

/** A server somebody wrote themselves: it signs in as it should, and then does what the test wants. */
export async function rogue(site: Site, opts: { key?: SigningKey; name?: string; proof?: (nonce: string, key: SigningKey) => Promise<unknown>; say?: (ask: Extract<FromSite, { type: "ask" }>, send: (message: unknown) => void) => void } = {}) {
  const { key = newKey(), name = "rogue" } = opts;
  const socket = new WebSocket(site.url.replace("http", "ws") + NAMES_PATH);
  const heard: FromSite[] = [];
  const state = { closed: false };
  socket.onclose = () => (state.closed = true);
  const send = (message: unknown) => socket.send(typeof message === "string" ? message : JSON.stringify(message));
  socket.onmessage = async ({ data }) => {
    const message: FromSite = JSON.parse(String(data));
    heard.push(message);
    if (message.type === "prove") {
      const claim: FromServer = { v: VERSION, type: "claim", key: key.x, proof: await signProof(key, { at: site.url, nonce: message.nonce, want: "serve", name }) };
      send(opts.proof ? await opts.proof(message.nonce, key) : claim);
    }
    if (message.type === "ask") opts.say?.(message, send);
  };
  await until(() => state.closed || heard.some((m) => m.type === "open" || m.type === "refused"));
  return { key, heard, send, closed: () => state.closed, close: () => socket.close(), refusal: () => heard.flatMap((m) => (m.type === "refused" ? m.why : [])).at(0) };
}

/** Answers a server on the line could send, for one question. */
export const answering =
  (raw: unknown) =>
  (ask: Extract<FromSite, { type: "ask" }>, send: (message: unknown) => void): void =>
    send({ v: VERSION, type: "answer", id: ask.id, answer: ask.ask.kind === "alive" ? null : raw });
