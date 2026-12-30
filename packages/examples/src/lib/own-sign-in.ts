import { createPublicKey } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { exportJWK, generateKeyPair, jwtVerify } from "jose";
import Provider, { errors, type JWK, type KoaContextWithOIDC } from "oidc-provider";
import { z } from "zod";
import { REFUSED, SIGN_IN_CLAIM, holderOf, isRefusal, signInId, type Account, type Accounts, type Refusal, type Welcome } from "./accounts";
import { readJsonFile, writeJsonFile } from "./json-file";
import { openOidcStore } from "./oidc-store";
import { SITE_CLIENT_ID } from "./own-sign-in-env";
import type { RateLimiter } from "./rate-limit";
import { ACCOUNT_COOKIE } from "./session-cookies";

// Sign-in for a site that has no identity provider: the site is its own, for its pages and for the
// assistants that connect to /mcp. The protocol is oidc-provider, a certified library; this file only
// says who may sign in, what they agree to, and where the pages are (/sign-in and /welcome in demo/).

const ACCESS_SECONDS = 3_600;
const DAY_SECONDS = 86_400;
const SCOPE = "openid profile email";
const MAX_FORM_BYTES = 16_384;

export interface OwnSignInDeps {
  readonly issuer: string;
  readonly accounts: Accounts;
  readonly openWelcome: (token: string) => Welcome | null;
  readonly secret: string;
  readonly keysPath: string;
  readonly storePath: string;
  /** Sign-ins begun from one address. */
  readonly startsFrom: RateLimiter;
  /**
   * Failed tries from one address. There is no limit per account: a stranger could use that one up,
   * and keep out the person who has the right password.
   */
  readonly triesFrom: RateLimiter;
  /** New accounts and new assistants from one address. */
  readonly arrivals: RateLimiter;
  /** What a visitor is counted by (address-block.ts). */
  readonly addressOf: (req: IncomingMessage) => string;
}

/** What the sign-in page shows. */
export type SignInView =
  | { readonly kind: "sign-in"; readonly forAssistant: string | null }
  | { readonly kind: "agree"; readonly assistant: string; readonly returnsTo: string; readonly email: string };

export interface OwnSignIn {
  /** Answers the request if it belongs to sign-in; otherwise leaves it alone. */
  handle(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<boolean>;
  view(uid: string): Promise<SignInView | null>;
  /** Ends the sign-in this browser's ACCOUNT_COOKIE names, also for anybody who copied its cookies. */
  signOut(cookie: string): Promise<void>;
}

const PrivateKey = z.looseObject({ kty: z.literal("RSA"), kid: z.string(), n: z.string(), e: z.string(), d: z.string() });

/** Made on the first start and kept: a new one would sign everybody out. */
async function signingKey(path: string): Promise<z.infer<typeof PrivateKey>> {
  const stored = readJsonFile(path, PrivateKey.nullable(), null);
  if (stored) return stored;
  const { privateKey } = await generateKeyPair("RS256", { extractable: true });
  const key = PrivateKey.parse({ ...(await exportJWK(privateKey)), kid: crypto.randomUUID(), alg: "RS256", use: "sig" });
  writeJsonFile(path, key);
  return key;
}

async function bodyOf(req: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_FORM_BYTES) return null;
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const isWeb = (uri: unknown) => typeof uri === "string" && URL.canParse(uri) && ["https:", "http:"].includes(new URL(uri).protocol);

/** Desktop assistants return to an address like cursor://, which the library allows for "native" clients, and they do not say they are one. */
function readRegistration(text: string): unknown {
  const asked = z.looseObject({ redirect_uris: z.array(z.unknown()) }).safeParse(JSON.parse(text));
  if (!asked.success || "application_type" in asked.data) return JSON.parse(text);
  return asked.data.redirect_uris.every(isWeb) ? asked.data : { ...asked.data, application_type: "native" };
}

const reply = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};
const goTo = (res: ServerResponse, path: string) => {
  res.writeHead(303, { location: path, "cache-control": "no-store" });
  res.end();
};

export async function openOwnSignIn(deps: OwnSignInDeps): Promise<OwnSignIn> {
  const { issuer, accounts } = deps;
  const base = new URL(issuer);
  const mcp = `${issuer}/mcp`;
  const signer = await signingKey(deps.keysPath);
  const publicKey = createPublicKey({ key: signer, format: "jwk" });
  const claimsOf = ({ id, name, email }: Account) => ({ sub: id, name, email, email_verified: false });

  const provider: Provider = new Provider(issuer, {
    adapter: openOidcStore(deps.storePath, (id) => accounts.signedInAs(id) !== undefined),
    jwks: { keys: [signer satisfies JWK] },
    clients: [
      {
        client_id: SITE_CLIENT_ID,
        token_endpoint_auth_method: "none",
        redirect_uris: [`${issuer}/callback`],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      },
    ],
    scopes: ["openid", "profile", "email", "offline_access"],
    claims: { openid: ["sub"], profile: ["name"], email: ["email", "email_verified"] },
    // The site reads the name for its forms from the id token, as it does with any provider.
    conformIdTokenClaims: false,
    pkce: { required: () => true },
    responseTypes: ["code"],
    routes: { authorization: "/oauth2/authorize", token: "/oauth2/token", jwks: "/oauth2/jwks", registration: "/oauth2/register" },
    cookies: { keys: [deps.secret], names: { session: ACCOUNT_COOKIE, interaction: "dt_sign_in", resume: "dt_sign_in_resume" } },
    features: {
      devInteractions: { enabled: false },
      rpInitiatedLogout: { enabled: false },
      userinfo: { enabled: false },
      pushedAuthorizationRequests: { enabled: false },
      dPoP: { enabled: false },
      registration: { enabled: true },
      resourceIndicators: {
        enabled: true,
        defaultResource: (_ctx, client) => (client?.clientId === SITE_CLIENT_ID ? issuer : mcp),
        useGrantedResource: () => true,
        getResourceServerInfo: (_ctx, resource, client) => {
          if (resource !== (client.clientId === SITE_CLIENT_ID ? issuer : mcp)) throw new errors.InvalidTarget();
          return { scope: SCOPE, audience: resource, accessTokenFormat: "jwt", accessTokenTTL: ACCESS_SECONDS, jwt: { sign: { alg: "RS256" } } };
        },
      },
    },
    ttl: { Session: 14 * DAY_SECONDS, Grant: 90 * DAY_SECONDS, RefreshToken: 30 * DAY_SECONDS, Interaction: 3_600, IdToken: ACCESS_SECONDS },
    issueRefreshToken: (_ctx, client) => client.grantTypeAllowed("refresh_token"),
    expiresWithSession: () => false,
    findAccount: (_ctx, id) => {
      const account = accounts.signedInAs(id);
      return account && { accountId: id, claims: () => claimsOf(account) };
    },
    formats: {
      customizers: {
        jwt(_ctx, token, jwt) {
          const signIn = "accountId" in token ? token.accountId : undefined;
          const account = accounts.signedInAs(signIn ?? "");
          if (!account) throw new errors.InvalidGrant("this sign-in has ended");
          jwt.payload = { ...jwt.payload, sub: account.id, [SIGN_IN_CLAIM]: signIn };
        },
      },
    },
    interactions: { url: (_ctx, { uid }) => `/sign-in/${uid}` },
    // The site's own sign-in needs no consent. An assistant's does, once.
    async loadExistingGrant(ctx) {
      const { client, session, result } = ctx.oidc;
      if (!client || !session?.accountId) return undefined;
      const id = result?.consent?.grantId ?? session.grantIdFor(client.clientId);
      const known = id ? await ctx.oidc.provider.Grant.find(id) : undefined;
      return known ?? (client.clientId === SITE_CLIENT_ID ? grantTo(session.accountId, SITE_CLIENT_ID, issuer) : undefined);
    },
    renderError: (ctx: KoaContextWithOIDC, out) => {
      ctx.type = "text/plain";
      ctx.body = `Sign-in stopped: ${out.error_description ?? out.error}. Go back and start again.`;
    },
  });
  // The library names addresses by what the request says it was sent to. Behind a proxy that is not the
  // public address, and a caller could choose it, so every request is told the configured one.
  provider.proxy = true;
  provider.on("server_error", (_ctx, err) => console.error("[sign-in]", err));
  const answer = provider.callback();

  async function grantTo(accountId: string, clientId: string, resource: string) {
    const grant = new provider.Grant({ accountId, clientId });
    grant.addOIDCScope(`${SCOPE} offline_access`);
    grant.addResourceScope(resource, SCOPE);
    await grant.save();
    return grant;
  }

  /** A person's own words about an assistant's name are the assistant's: shown, never believed. */
  async function view(uid: string): Promise<SignInView | null> {
    const interaction = await provider.Interaction.find(uid);
    if (!interaction) return null;
    const client = await provider.Client.find(String(interaction.params.client_id));
    if (!client) return null;
    const assistant = client.clientId === SITE_CLIENT_ID ? null : (client.clientName ?? "An assistant");
    if (interaction.prompt.name === "login") return { kind: "sign-in", forAssistant: assistant };
    const account = accounts.signedInAs(interaction.session?.accountId ?? "");
    if (!assistant || !account) return null;
    const back = new URL(String(interaction.params.redirect_uri));
    return { kind: "agree", assistant, returnsTo: isWeb(back.href) ? back.host : `${back.protocol}//`, email: account.email };
  }

  async function signOut(cookie: string): Promise<void> {
    const session = await provider.Session.find(cookie);
    if (!session) return;
    // The grant is what the site's refresh token hangs on. An assistant has its own, and stays connected.
    const grant = await provider.Grant.find(session.grantIdFor(SITE_CLIENT_ID) ?? "");
    await grant?.destroy();
    await session.destroy();
  }

  async function submitted(req: IncomingMessage, res: ServerResponse, uid: string): Promise<void> {
    const text = await bodyOf(req);
    const form = new URLSearchParams(text ?? "");
    const field = (name: string) => form.get(name) ?? "";
    const joining = field("act") === "sign-up";
    const again = (why: Refusal | "slow") => goTo(res, `/sign-in/${uid}?${joining ? "new=1&" : ""}error=${why}`);
    // Checks that this browser is the one that started here.
    const interaction = await provider.interactionDetails(req, res).catch(() => null);
    if (!interaction || interaction.uid !== uid) return goTo(res, `/sign-in/${uid}`);
    const finish = (result: Parameters<typeof provider.interactionFinished>[2]) => provider.interactionFinished(req, res, result, { mergeWithLastSubmission: true });

    if (interaction.prompt.name === "consent") {
      const accountId = interaction.session?.accountId;
      if (field("act") !== "agree" || !accountId) return finish({ error: "access_denied", error_description: "The person said no." });
      const grant = await grantTo(accountId, String(interaction.params.client_id), mcp);
      return finish({ consent: { grantId: grant.jti } });
    }
    const from = deps.addressOf(req);
    if (!deps.triesFrom.check(from).allowed) return again("slow");
    if (joining && !deps.arrivals.check(`account ${from}`).allowed) return again("slow");
    const who = joining
      ? await accounts.signUp({ email: field("email"), name: field("name"), password: field("password") })
      : await accounts.signIn({ email: field("email"), password: field("password") });
    if (!who.ok) return again(who.why);
    deps.triesFrom.forgive(from);
    return finish({ login: { accountId: signInId(who.value) } });
  }

  async function welcomed(req: IncomingMessage, res: ServerResponse, token: string): Promise<void> {
    const form = new URLSearchParams((await bodyOf(req)) ?? "");
    const link = deps.openWelcome(token);
    if (!link) return goTo(res, `/welcome/${token}`);
    const set = await accounts.welcome(link, { name: form.get("name") ?? "", password: form.get("password") ?? "" });
    return goTo(res, set.ok ? "/auth/login?returnTo=/dashboard" : `/welcome/${token}?error=${set.why}`);
  }

  /** The library answers this only for its own opaque tokens, and an assistant's token is one for /mcp. */
  async function userinfo(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const [scheme, token] = (req.headers.authorization ?? "").split(" ");
    const verified = scheme === "Bearer" && token ? await jwtVerify(token, publicKey, { issuer, audience: [issuer, mcp], algorithms: ["RS256"] }).catch(() => null) : null;
    const account = verified && token ? holderOf(token, accounts) : undefined;
    return account ? reply(res, 200, claimsOf(account)) : reply(res, 401, { error: "invalid_token" });
  }

  return {
    view,
    signOut,
    async handle(req, res, pathname) {
      const [, first, second, ...more] = pathname.split("/");
      if (req.method === "POST" && first === "sign-in" && second && more.length === 0) {
        await submitted(req, res, second);
        return true;
      }
      if (req.method === "POST" && first === "welcome" && second && more.length === 0) {
        await welcomed(req, res, second);
        return true;
      }
      if (pathname === "/oauth2/userinfo") {
        await userinfo(req, res);
        return true;
      }
      const discovery = pathname === "/.well-known/oauth-authorization-server" || pathname === "/.well-known/openid-configuration";
      if (first !== "oauth2" && !discovery) return false;
      if (discovery) req.url = "/.well-known/openid-configuration";
      if (pathname === "/oauth2/authorize" && !deps.startsFrom.check(deps.addressOf(req)).allowed) {
        res.writeHead(429, { "content-type": "text/plain" });
        res.end("Too many sign-ins were started from your address just now. Try again in a quarter of an hour.");
        return true;
      }
      if (pathname === "/oauth2/register" && req.method === "POST") {
        const text = deps.arrivals.check(`assistant ${deps.addressOf(req)}`).allowed ? await bodyOf(req) : null;
        if (text === null) {
          reply(res, 429, { error: "too_many_requests", error_description: "Too many assistants were added just now. Try again in an hour." });
          return true;
        }
        try {
          Object.assign(req, { body: readRegistration(text) });
        } catch {
          reply(res, 400, { error: "invalid_client_metadata", error_description: "That is not JSON." });
          return true;
        }
      }
      req.headers.host = base.host;
      req.headers["x-forwarded-host"] = base.host;
      req.headers["x-forwarded-proto"] = base.protocol.slice(0, -1);
      await answer(req, res);
      return true;
    },
  };
}

/** The sentence for an `error` in a sign-in page's address. Null for anything this file did not put there. */
export function refusalText(error: string | undefined): string | null {
  if (error === "slow") return "That was a lot of tries. Wait a quarter of an hour, then try again.";
  return isRefusal(error) ? REFUSED[error] : null;
}
