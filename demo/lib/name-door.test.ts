import { afterEach, expect, test } from "bun:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { changeName, startNameLink } from "@open-deltat/examples/lib/name-link";
import { createNameHub, type NameHub } from "@open-deltat/examples/lib/name-hub";
import { NOTHING_OFFLINE, openNameRegistry } from "@open-deltat/examples/lib/name-registry";
import { NAMES_PATH } from "@open-deltat/examples/lib/name-wire";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nameDoor } from "./name-door";

const open: (() => void)[] = [];
afterEach(() => open.splice(0).forEach((stop) => stop()));

const newKey = () => {
  const { x = "", d = "" } = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
  return { kty: "OKP", crv: "Ed25519", kid: "test", x, d } as const;
};

/** The door on a real local port, with names given out behind it or not. */
async function site(gives: boolean) {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
  const url = `http://localhost:${(server.address() as AddressInfo).port}`;
  const path = join(mkdtempSync(join(tmpdir(), "name-door-")), "names.json");
  const hub: NameHub | null = gives ? createNameHub({ names: openNameRegistry({ path, offline: () => NOTHING_OFFLINE }), at: url, addressOf: (name) => `${url}/at/${name}` }) : null;
  const enter = nameDoor(hub, () => "here");
  server.on("upgrade", (req, socket, head) => enter(req, socket, head));
  open.push(() => (hub?.stop(), server.closeAllConnections(), server.close()));
  return { url, hub };
}

/** What a page in somebody's browser gets: a browser always says which site the page is from. */
const fromAPage = (url: string, origin: string) =>
  new Promise<string>((resolve) => {
    const socket = new WebSocket(url.replace("http", "ws") + NAMES_PATH, { headers: { Origin: origin } });
    socket.onmessage = ({ data }) => resolve(String(data));
    socket.onclose = () => resolve("closed");
    socket.onerror = () => resolve("closed");
  });

test("a web page cannot call in with its visitor's address, and an owner's server can", async () => {
  const { url, hub } = await site(true);
  for (const origin of ["https://cats.example", url, "null"]) expect(await fromAPage(url, origin)).toBe("closed");
  expect(await changeName({ site: url, key: newKey(), name: "club" })).toEqual({ ok: true, name: "club", address: `${url}/at/club` });
  expect(hub?.names.holderOf("club")?.kind).toBe("server");
});

test("while names are not given out, the script that asks for one is told so", async () => {
  const { url } = await site(false);
  expect(await changeName({ site: url, key: newKey(), name: "club" })).toMatchObject({ ok: false, error: expect.stringContaining("not give out names yet") });
  expect(await fromAPage(url, "https://cats.example")).toBe("closed");
});

test("and so is a server that wants to connect, once and not every minute", async () => {
  const { url } = await site(false);
  const said: string[] = [];
  const link = startNameLink({ site: url, name: "club", key: newKey(), answer: async () => null, pause: () => 20, log: (line) => said.push(line) });
  open.push(link.stop);
  await Bun.sleep(400);
  expect(link.state()).toEqual({ kind: "refused", why: "not_given" });
  expect(said).toEqual([expect.stringContaining("not give out names yet")]);
});
