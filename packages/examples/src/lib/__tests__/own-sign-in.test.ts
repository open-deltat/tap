import { afterAll, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { makeWelcome, openAccounts, readWelcome, REFUSED } from "../accounts";
import { openOwnSignIn } from "../own-sign-in";
import { ownSignInEnv } from "../own-sign-in-env";
import { createRateLimiter } from "../rate-limit";

const SECRET = "test-only-secret";
const PASSWORD = "a long enough one";
const dir = mkdtempSync(join(tmpdir(), "own-sign-in-"));
const servers: Server[] = [];
afterAll(() => {
  servers.forEach((s) => s.close());
  rmSync(dir, { recursive: true, force: true });
});

async function site({ name = crypto.randomUUID() as string, tries = 20, at = 0 } = {}) {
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
    triesFrom: createRateLimiter({ limit: tries, windowMs: 60_000 }),
    triesOn: createRateLimiter({ limit: 500, windowMs: 60_000 }),
    arrivals: createRateLimiter({ limit: 30, windowMs: 60_000 }),
    addressOf: () => "test",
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
function browser() {
  const jar = new Map<string, string>();
  return async function go(url: string, form?: Record<string, string>): Promise<{ url: string; status: number }> {
    const res = await fetch(url, {
      method: form ? "POST" : "GET",
      redirect: "manual",
      headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") },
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

    // The refresh token itself is not in the file, only its hash.
    expect(readFileSync(one.path("store"), "utf-8")).not.toContain(got.body.refresh_token ?? "missing");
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

  test("a list of passwords stops being tried", async () => {
    const { issuer, accounts } = await site({ tries: 3 });
    await accounts.signUp({ email: "ada@example.org", name: "Ada", password: PASSWORD });
    const go = browser();
    const page = await go(authorize(issuer).url);
    const answers: (string | null)[] = [];
    for (const password of ["one", "two", "three", PASSWORD]) {
      answers.push(new URL((await go(page.url, { act: "sign-in", email: "ada@example.org", password })).url).searchParams.get("error"));
    }
    expect(answers).toEqual(["wrong", "wrong", "wrong", "slow"]);
  });
});

describe("accounts", () => {
  test("one email, one account, also when two people ask at the same moment", async () => {
    const path = join(dir, "race.json");
    const accounts = openAccounts(path);
    const got = await Promise.all(["Ada", "Eve", "Ivy"].map((name) => accounts.signUp({ email: "same@example.org", name, password: PASSWORD })));
    expect(got.filter((g) => g.ok)).toHaveLength(1);
    expect(openAccounts(path).byEmail("same@example.org")?.name).toBeOneOf(["Ada", "Eve", "Ivy"]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, "utf-8")).not.toContain(PASSWORD);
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
