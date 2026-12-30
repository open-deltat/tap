import { afterAll, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { makeWelcome, openAccounts, readWelcome, REFUSED } from "../accounts";
import { addressBlock } from "../address-block";
import { MAX_CLIENTS, MAX_UNDER_WAY, openOidcStore } from "../oidc-store";
import { openOwnSignIn } from "../own-sign-in";
import { ownSignInEnv } from "../own-sign-in-env";
import { createRateLimiter } from "../rate-limit";
import { databasePath } from "../database";
import { textOnDisk } from "./database-fixtures";

const SECRET = "test-only-secret";
const PASSWORD = "a long enough one";
const dir = mkdtempSync(join(tmpdir(), "own-sign-in-"));
const servers: Server[] = [];
afterAll(() => {
  servers.forEach((s) => s.close());
  rmSync(dir, { recursive: true, force: true });
});

async function site({ name = crypto.randomUUID() as string, tries = 20, starts = 1_000, at = 0 } = {}) {
  const path = (file: string) => join(dir, `${name}-${file}.json`);
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(at, "127.0.0.1", resolve));
  servers.push(server);
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const issuer = `http://127.0.0.1:${port}`;
  const accounts = openAccounts(path("accounts"));
  const signIn = await openOwnSignIn({
    issuer,
    accounts,
    openWelcome: (token) => readWelcome(token, { accounts, secret: SECRET, now: Date.now() }),
    secret: SECRET,
    keysPath: path("keys"),
    storePath: path("store"),
    startsFrom: createRateLimiter({ limit: starts, windowMs: 60_000 }),
    triesFrom: createRateLimiter({ limit: tries, windowMs: 60_000 }),
    arrivals: createRateLimiter({ limit: 30, windowMs: 60_000 }),
    addressOf: (req) => String(req.headers["x-from"] ?? "test"),
  });
  server.on("request", async (req, res) => {
    const pathname = new URL(req.url ?? "/", issuer).pathname;
    if (!(await signIn.handle(req, res, pathname))) res.end(`page ${pathname}`);
  });
  const stop = () => {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return { issuer, port, accounts, signIn, path, stop };
}

/** Follows redirects and keeps cookies, as a browser does. */
function browser(jar = new Map<string, string>(), from = "test") {
  return async function go(url: string, form?: Record<string, string>): Promise<{ url: string; status: number }> {
    const res = await fetch(url, {
      method: form ? "POST" : "GET",
      redirect: "manual",
      headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "), "x-from": from },
      body: form && new URLSearchParams(form),
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair = ""] = line.split(";");
      jar.set(pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1));
    }
    const to = res.headers.get("location");
    return to && !new URL(to, url).pathname.startsWith("/callback") ? go(new URL(to, url).href) : { url: to ? new URL(to, url).href : url, status: res.status };
  };
}

const uidOf = (url: string) => new URL(url).pathname.split("/")[2] ?? "";

function authorize(issuer: string, change: Record<string, string> = {}) {
  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: "site",
    redirect_uri: `${issuer}/callback`,
    scope: "openid profile email",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state: "s",
    ...change,
  });
  return { verifier, url: `${issuer}/oauth2/authorize?${query}` };
}

const token = async (issuer: string, form: Record<string, string>) => {
  const res = await fetch(`${issuer}/oauth2/token`, { method: "POST", body: new URLSearchParams(form) });
  return { status: res.status, body: (await res.json()) as Record<string, string> };
};

const register = async (issuer: string, redirect: string) => {
  const res = await fetch(`${issuer}/oauth2/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Helper", redirect_uris: [redirect], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"] }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, string> };
};

describe("a site that signs people in by itself", () => {
  test("a new account signs in with no consent page, and its token is for the site only", async () => {
    const { issuer, accounts } = await site();
    const go = browser();
    const { url, verifier } = authorize(issuer);
    const page = await go(url);
    const done = await go(page.url, { act: "sign-up", email: "Gus@Example.org", name: "Gus", password: PASSWORD });
    const code = new URL(done.url).searchParams.get("code") ?? "";
    const got = await token(issuer, { grant_type: "authorization_code", code, client_id: "site", redirect_uri: `${issuer}/callback`, code_verifier: verifier });
    const { payload } = await jwtVerify(got.body.access_token ?? "", createRemoteJWKSet(new URL(`${issuer}/oauth2/jwks`)), { issuer });
    expect(payload.aud).toBe(issuer);
    expect(payload.sub).toBe(accounts.byEmail("gus@example.org")?.id);
    expect(accounts.byEmail("gus@example.org")?.owner).toBe(false);
    const who = await fetch(`${issuer}/oauth2/userinfo`, { headers: { authorization: `Bearer ${got.body.access_token}` } });
    expect(await who.json()).toMatchObject({ name: "Gus", email: "gus@example.org", email_verified: false });
    // The code is worth nothing a second time, and a used refresh token neither.
    expect((await token(issuer, { grant_type: "authorization_code", code, client_id: "site", redirect_uri: `${issuer}/callback`, code_verifier: verifier })).status).toBe(400);
  });

  test("an assistant needs the person's yes, once, and survives a restart by its refresh token", async () => {
    const name = crypto.randomUUID();
    const one = await site({ name });
    await one.accounts.signUp({ email: "ada@example.org", name: "Ada", password: PASSWORD });
    const { body: client } = await register(one.issuer, "http://127.0.0.1:9/callback");
    const go = browser();
    const { url, verifier } = authorize(one.issuer, { client_id: client.client_id ?? "", redirect_uri: "http://127.0.0.1:9/callback", resource: `${one.issuer}/mcp` });
    const page = await go(url);
    expect(await one.signIn.view(uidOf(page.url))).toEqual({ kind: "sign-in", forAssistant: "Helper" });
    const asked = await go(page.url, { act: "sign-in", email: "ada@example.org", password: PASSWORD });
    expect(await one.signIn.view(uidOf(asked.url))).toEqual({ kind: "agree", assistant: "Helper", returnsTo: "127.0.0.1:9", email: "ada@example.org" });
    const done = await go(asked.url, { act: "agree" });
    const code = new URL(done.url).searchParams.get("code") ?? "";
    const got = await token(one.issuer, { grant_type: "authorization_code", code, client_id: client.client_id ?? "", redirect_uri: "http://127.0.0.1:9/callback", code_verifier: verifier });
    const { payload } = await jwtVerify(got.body.access_token ?? "", createRemoteJWKSet(new URL(`${one.issuer}/oauth2/jwks`)));
    expect(payload.aud).toBe(`${one.issuer}/mcp`);

    // The refresh token itself is not on the disk, only its hash.
    expect(textOnDisk(one.path("store"))).toContain("RefreshToken:");
    expect(textOnDisk(one.path("store"))).not.toContain(got.body.refresh_token ?? "missing");
    await one.stop();
    const again = await site({ name, at: one.port });
    const fresh = await token(again.issuer, { grant_type: "refresh_token", refresh_token: got.body.refresh_token ?? "", client_id: client.client_id ?? "" });
    expect(fresh.body.error_description ?? fresh.body.error).toBeUndefined();
    expect((await token(again.issuer, { grant_type: "refresh_token", refresh_token: got.body.refresh_token ?? "", client_id: client.client_id ?? "" })).status).toBe(400);
  });

  test("no is no", async () => {
    const { issuer, accounts } = await site();
    await accounts.signUp({ email: "ada@example.org", name: "Ada", password: PASSWORD });
    const { body: client } = await register(issuer, "http://127.0.0.1:9/callback");
    const go = browser();
    const page = await go(authorize(issuer, { client_id: client.client_id ?? "", redirect_uri: "http://127.0.0.1:9/callback" }).url);
    const asked = await go(page.url, { act: "sign-in", email: "ada@example.org", password: PASSWORD });
    const done = await go(asked.url, { act: "refuse" });
    expect(new URL(done.url).searchParams.get("error")).toBe("access_denied");
    expect(new URL(done.url).searchParams.get("code")).toBeNull();
  });

  test("a sign-in page opened in one browser cannot be answered from another", async () => {
    const { issuer, accounts } = await site();
    await accounts.signUp({ email: "eve@example.org", name: "Eve", password: PASSWORD });
    const page = await browser()(authorize(issuer).url);
    const other = await browser()(page.url, { act: "sign-in", email: "eve@example.org", password: PASSWORD });
    expect(new URL(other.url).pathname).toStartWith("/sign-in/");
  });

  test.each([
    ["another return address", { redirect_uri: "https://evil.example/callback" }, 400],
    ["no proof key", { code_challenge: "" }, 303],
    ["somebody else's resource", { resource: "https://evil.example/mcp" }, 303],
  ])("refuses %s", async (_name, change, status) => {
    const { issuer } = await site();
    const res = await fetch(authorize(issuer, change).url, { redirect: "manual" });
    expect(res.status).toBe(status);
    const to = res.headers.get("location");
    if (to) expect(new URL(to).searchParams.get("error")).toBeString();
  });

  test("cursor:// may register, javascript: may not", async () => {
    const { issuer } = await site();
    expect((await register(issuer, "cursor://anysphere.cursor-mcp/oauth/callback")).status).toBe(201);
    expect((await register(issuer, "javascript:alert(1)")).status).toBe(400);
  });

  test("a list of passwords stops being tried, and only where it is tried from", async () => {
    const { issuer, accounts } = await site({ tries: 3 });
    await accounts.signUp({ email: "ada@example.org", name: "Ada", password: PASSWORD });
    const tryFrom = async (from: string, password: string) => {
      const go = browser(new Map(), from);
      const page = await go(authorize(issuer).url);
      const { searchParams } = new URL((await go(page.url, { act: "sign-in", email: "ada@example.org", password })).url);
      return searchParams.has("code") ? "in" : searchParams.get("error");
    };
    // Sent together, so that none of them sees the others fail.
    const guesses = await Promise.all(Array.from({ length: 6 }, (_, i) => tryFrom("a stranger", `guess ${i}`)));
    expect(guesses.sort()).toEqual(["slow", "slow", "slow", "wrong", "wrong", "wrong"]);
    expect(await tryFrom("a stranger", PASSWORD)).toBe("slow");
    // Signing in counts for nothing, so a clubhouse with one address is not kept out by its own members.
    for (let i = 0; i < 5; i++) expect(await tryFrom("the clubhouse", PASSWORD)).toBe("in");
  });

  test("sign-ins begun and left stop at a limit per address, and keep nobody else out", async () => {
    const { issuer, accounts } = await site({ starts: 3 });
    await accounts.signUp({ email: "ada@example.org", name: "Ada", password: PASSWORD });
    const begun = await Promise.all(Array.from({ length: 5 }, () => fetch(authorize(issuer).url, { redirect: "manual", headers: { "x-from": "a stranger" } })));
    expect(begun.map((r) => r.status).sort()).toEqual([303, 303, 303, 429, 429]);
    const go = browser(new Map(), "somebody else");
    const page = await go(authorize(issuer).url);
    expect((await go(page.url, { act: "sign-in", email: "ada@example.org", password: PASSWORD })).url).toContain("code=");
  });
});

/** One person signed in on the site, with an assistant connected. */
async function settled(at: Awaited<ReturnType<typeof site>>, who: { act: "sign-up" | "sign-in"; email: string; password: string }) {
  const { issuer } = at;
  const jar = new Map<string, string>();
  const go = browser(jar);
  const start = authorize(issuer);
  const page = await go(start.url);
  const done = await go(page.url, { name: "Somebody", ...who });
  const swap = (code: string, client_id: string, redirect_uri: string, code_verifier: string) =>
    token(issuer, { grant_type: "authorization_code", code, client_id, redirect_uri, code_verifier }).then((got) => got.body);
  const codeIn = (url: string) => new URL(url).searchParams.get("code") ?? "";
  const web = await swap(codeIn(done.url), "site", `${issuer}/callback`, start.verifier);

  const redirect_uri = "http://127.0.0.1:9/callback";
  const { body: client } = await register(issuer, redirect_uri);
  const client_id = client.client_id ?? "";
  const ask = authorize(issuer, { client_id, redirect_uri });
  const agreed = await go((await go(ask.url)).url, { act: "agree" });
  const helper = await swap(codeIn(agreed.url), client_id, redirect_uri, ask.verifier);

  const whoIs = async (accessToken: string | undefined) => (await fetch(`${issuer}/oauth2/userinfo`, { headers: { authorization: `Bearer ${accessToken}` } })).status;
  const refresh = (id: string, refresh_token: string | undefined) => token(issuer, { grant_type: "refresh_token", client_id: id, refresh_token: refresh_token ?? "" });
  return {
    jar,
    /** Which of the ways in still work. */
    async waysIn() {
      const copy = browser(new Map(jar));
      return {
        browser: (await copy(authorize(issuer).url)).url.includes("code="),
        siteToken: (await whoIs(web.access_token)) === 200,
        assistantToken: (await whoIs(helper.access_token)) === 200,
        siteRefresh: (await refresh("site", web.refresh_token)).status === 200,
        assistantRefresh: (await refresh(client_id, helper.refresh_token)).status === 200,
      };
    },
  };
}
const ALL = { browser: true, siteToken: true, assistantToken: true, siteRefresh: true, assistantRefresh: true };
const NONE = { browser: false, siteToken: false, assistantToken: false, siteRefresh: false, assistantRefresh: false };

describe("who is left in an account", () => {
  const welcomeLink = (at: Awaited<ReturnType<typeof site>>, email: string, owner: boolean) => {
    const known = at.accounts.byEmail(email);
    return `${at.issuer}/welcome/${makeWelcome({ email, owner, accounts: known ? [known] : [], secret: SECRET, now: Date.now() })}`;
  };

  test("a stranger who took the owner's email first is out when the owner arrives, and the owner starts empty", async () => {
    const at = await site();
    const stranger = await settled(at, { act: "sign-up", email: "ada@example.org", password: "the stranger's one" });
    const before = at.accounts.byEmail("ada@example.org");
    await browser()(welcomeLink(at, "ada@example.org", true), { name: "Ada", password: PASSWORD });
    expect(await stranger.waysIn()).toEqual(NONE);
    const owner = at.accounts.byEmail("ada@example.org");
    expect(owner).toMatchObject({ name: "Ada", owner: true });
    expect(owner?.id).not.toBe(before?.id);
    expect(at.accounts.get(before?.id ?? "")).toBeUndefined();
    expect(openAccounts(at.path("accounts")).get(before?.id ?? "")).toBeUndefined();
    expect(await (await settled(at, { act: "sign-in", email: "ada@example.org", password: PASSWORD })).waysIn()).toEqual(ALL);
  });

  test.each([false, true])("a new password throws out whoever was in, and the account stays the same one (owner's link: %p)", async (ownersLink) => {
    const name = crypto.randomUUID();
    const at = await site({ name });
    await browser()(welcomeLink(at, "ada@example.org", true), { name: "Ada", password: "the first password" });
    const intruder = await settled(at, { act: "sign-in", email: "ada@example.org", password: "the first password" });
    const other = await settled(at, { act: "sign-up", email: "ben@example.org", password: PASSWORD });
    const before = at.accounts.byEmail("ada@example.org");
    await browser()(welcomeLink(at, "ada@example.org", ownersLink), { name: "Ada", password: PASSWORD });
    expect(at.accounts.byEmail("ada@example.org")).toMatchObject({ id: before?.id, owner: true });
    await at.stop();
    // After a restart too, from what is on disk.
    await site({ name, at: at.port });
    expect(await intruder.waysIn()).toEqual(NONE);
    expect(await other.waysIn()).toEqual(ALL);
  });

  test("signing out ends it for a copy of the cookies too, and leaves the assistant connected", async () => {
    const at = await site();
    const person = await settled(at, { act: "sign-up", email: "ada@example.org", password: PASSWORD });
    await at.signIn.signOut(person.jar.get("dt_account") ?? "");
    // The site's token runs out by itself within the hour.
    expect(await person.waysIn()).toEqual({ ...ALL, browser: false, siteRefresh: false });
    await at.signIn.signOut("made up");
    await at.signIn.signOut("");
  });
});

describe("what a sign-in store does when it is full", () => {
  const always = () => true;
  test("sign-ins under way push out only each other, and never one that is done", async () => {
    const store = openOidcStore(join(dir, "full.json"), always);
    await store("Session").upsert("done", { uid: "done" }, 3_600);
    for (let i = 0; i <= MAX_UNDER_WAY; i++) await store("Interaction").upsert(`i${i}`, { uid: `u${i}` }, 3_600);
    expect(await store("Interaction").find("i0")).toBeUndefined();
    expect(await store("Interaction").find(`i${MAX_UNDER_WAY}`)).toBeDefined();
    expect(await store("Session").find("done")).toBeDefined();
    await store("Session").upsert("another", { uid: "another" }, 3_600);
    expect(await store("Session").find("another")).toBeDefined();
  });

  test("anybody can register assistants, and only the ones nobody let in make room for the next", async () => {
    const clock = { at: Date.now() };
    const client = (id: string) => ({ client_id: id, client_id_issued_at: Math.floor(clock.at / 1000) });
    const path = join(dir, "clients.json");
    // Written at once: two thousand registrations write the file two thousand times.
    const rows = Array.from({ length: MAX_CLIENTS }, (_, i) => [`Client:${createHash("sha256").update(`c${i}`).digest("base64url")}`, { payload: client(`c${i}`), until: null }]);
    writeFileSync(path, JSON.stringify({ version: 1, rows }));
    const store = openOidcStore(path, always, () => clock.at);
    const clients = store("Client");
    const add = (id: string) => clients.upsert(id, client(id), 0);
    await store("Grant").upsert("yes", { clientId: "c0" }, 90 * 86_400);
    await add("one more");
    const there = async (id: string) => (await clients.find(id)) !== undefined;
    expect(await Promise.all(["c0", "c1", "c2", "one more"].map(there))).toEqual([true, false, true, true]);
    clock.at += 25 * 3_600_000;
    await add("tomorrow");
    expect(await Promise.all(["c0", "c2", "one more", "tomorrow"].map(there))).toEqual([true, false, false, true]);
  });
});

test.each([
  ["203.0.113.7", "203.0.113.7"],
  ["::ffff:203.0.113.7", "203.0.113.7"],
  ["2001:db8:1:2::1", "2001:db8:1:2::/64"],
  ["2001:0db8:0001:0002:ffff:ffff:ffff:ffff", "2001:db8:1:2::/64"],
  ["2001:db8::1", "2001:db8:0:0::/64"],
  ["::1", "0:0:0:0::/64"],
  ["fe80::1%en0", "fe80:0:0:0::/64"],
  ["unknown", "unknown"],
])("%s is counted as %s", (ip, block) => {
  expect(addressBlock(ip)).toBe(block);
});

describe("accounts", () => {
  test("one email, one account, also when two people ask at the same moment", async () => {
    const path = join(dir, "race.json");
    const accounts = openAccounts(path);
    const got = await Promise.all(["Ada", "Eve", "Ivy"].map((name) => accounts.signUp({ email: "same@example.org", name, password: PASSWORD })));
    expect(got.filter((g) => g.ok)).toHaveLength(1);
    expect(openAccounts(path).byEmail("same@example.org")?.name).toBeOneOf(["Ada", "Eve", "Ivy"]);
    expect(statSync(databasePath(dir)).mode & 0o777).toBe(0o600);
    expect(textOnDisk(path)).toContain("same@example.org");
    expect(textOnDisk(path)).not.toContain(PASSWORD);
  });

  test("a welcome link makes an owner once, and stops working when the password is set", async () => {
    const accounts = openAccounts(join(dir, "welcome.json"));
    const now = Date.now();
    const token = makeWelcome({ email: "Ada@example.org", owner: true, accounts: [], secret: SECRET, now }) ?? "";
    const read = (secret = SECRET, at = now) => readWelcome(token, { accounts, secret, now: at });
    expect(read("another secret")).toBeNull();
    expect(read(SECRET, now + 25 * 3_600_000)).toBeNull();
    const link = read();
    expect(link).toEqual({ email: "ada@example.org", owner: true });
    if (!link) return;
    const both = await Promise.all([accounts.welcome(link, { name: "Ada", password: PASSWORD }), accounts.welcome(link, { name: "Eve", password: PASSWORD })]);
    expect(both.map((b) => b.ok).sort()).toEqual([false, true]);
    expect(read()).toBeNull();
    expect(accounts.byEmail("ada@example.org")?.owner).toBe(true);
  });

  test("typing the owner's email first does not make an owner", async () => {
    const accounts = openAccounts(join(dir, "first.json"));
    const got = await accounts.signUp({ email: "ada@example.org", name: "Eve", password: PASSWORD });
    expect(got.ok && got.value.owner).toBe(false);
  });

  test.each([
    [{ email: "nope", name: "A", password: PASSWORD }, "email"],
    [{ email: "a@example.org", name: " ", password: PASSWORD }, "name"],
    [{ email: "a@example.org", name: "A", password: "short" }, "password"],
    [{ email: "a@example.org", name: "A", password: "x".repeat(201) }, "password"],
  ] as const)("refuses %j", async (input, why) => {
    expect(await openAccounts(join(dir, "none.json")).signUp(input)).toEqual({ ok: false, why });
    expect(REFUSED[why]).toBeString();
  });

  test("a file that cannot be read stops the server instead of starting empty", () => {
    const path = join(dir, "broken.json");
    writeFileSync(path, '{"version":1,"accou');
    expect(() => openAccounts(path)).toThrow();
  });
});

describe("the settings an own site fills in", () => {
  const good = { PUBLIC_BASE_URL: "https://book.example.org/", SESSION_SECRET: randomBytes(32).toString("base64"), PORT: "3000" };
  test("the site is its own issuer, and asks itself on this computer", () => {
    expect(ownSignInEnv(good)).toMatchObject({ AUTH_ISSUER: "https://book.example.org", AUTH_TOKEN_URL: "http://127.0.0.1:3000/oauth2/token", AUTH_MCP_AUDIENCE: "https://book.example.org/mcp" });
  });
  test.each([
    ["no address", { ...good, PUBLIC_BASE_URL: "" }, "PUBLIC_BASE_URL"],
    ["a short secret", { ...good, SESSION_SECRET: "abc" }, "SESSION_SECRET"],
  ])("says what is missing: %s", (_name, env, says) => {
    expect(() => ownSignInEnv(env)).toThrow(says);
  });
});
