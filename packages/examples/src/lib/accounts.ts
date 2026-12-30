import { createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { decodeJwt } from "jose";
import { ulid } from "ulid";
import { z } from "zod";
import { bookerEmail, type Outcome } from "./bookable-service";
import { requireDisplayText } from "./display-text";
import { listFile } from "./move-files";
import { readStrictly, sharedRows } from "./shared-rows";

// The people who have an account on a site that signs people in by itself (own-sign-in.ts).
//
// Such a site checks no address by email, so one here is what somebody typed, never verified. Two things
// follow. An owner is made only by whoever runs the server, with a link from the command line
// (scripts/welcome-link.ts), never by typing the right address first. And a forgotten password is
// answered the same way: the operator makes that person a new link.

const Account = z.object({
  id: z.string(),
  /** Lower case. */
  email: z.string(),
  name: z.string(),
  passwordHash: z.string(),
  /** May set up calendars. Everybody else can only book. */
  owner: z.boolean(),
  createdAt: z.number(),
  /** When the password was last set. A welcome link works only while this has not moved on. */
  passwordAt: z.number(),
});
export type Account = Readonly<z.infer<typeof Account>>;
/**
 * What a sign-in is remembered under: the account and the password it was made with. Every session,
 * token and connected assistant carries it, so a new password ends all of them at once.
 */
export const signInId = ({ id, passwordAt }: Account): string => `${id}.${passwordAt}`;
/** Where an access token carries it. */
export const SIGN_IN_CLAIM = "sign_in";

/** Whose sign-in a token of this site is from, or undefined once that person has a new password. The caller has checked the signature. */
export function holderOf(token: string, accounts: Pick<Accounts, "signedInAs">): Account | undefined {
  const { [SIGN_IN_CLAIM]: signIn } = decodeJwt(token);
  return typeof signIn === "string" ? accounts.signedInAs(signIn) : undefined;
}

export const accountsFile = listFile("accounts", "id", { strict: Account });
/** Without one of them, somebody else could take that person's email. */
const openRows = (path: string) =>
  sharedRows(path, accountsFile, (rows) => new Map(rows.map(([id, row]) => [id, readStrictly(path, Account, row)])));

export const MIN_PASSWORD = 10;
const MAX_PASSWORD = 200;
const MAX_NAME = 60;
export const MAX_ACCOUNTS = 50_000;

export const REFUSED = {
  wrong: "That email and password do not go together.",
  taken: "There is already an account with this email. Sign in, or ask whoever runs this site for a new password.",
  password: `A password has at least ${MIN_PASSWORD} characters.`,
  name: `Your name is missing or longer than ${MAX_NAME} characters.`,
  email: "That email does not look right.",
  full: "No new accounts can be made here right now.",
  link: "This link has been used or has run out. Ask whoever runs this site for a new one.",
} as const;
export type Refusal = keyof typeof REFUSED;
export const isRefusal = (value: unknown): value is Refusal => typeof value === "string" && Object.hasOwn(REFUSED, value);

type Answer<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly why: Refusal };
const no = (why: Refusal) => ({ ok: false, why }) as const;

export interface Accounts {
  get(id: string): Account | undefined;
  /** The account a sign-in is for, while its password is still the one it was made with. */
  signedInAs(signInId: string): Account | undefined;
  signUp(input: { email: string; name: string; password: string }): Promise<Answer<Account>>;
  signIn(input: { email: string; password: string }): Promise<Answer<Account>>;
  /**
   * Set the password of the account the link names, or make that account.
   *
   * An owner's link does not raise an account that only books: emails are not verified, so a stranger
   * may have made it. It is replaced by a new one, and what the stranger booked or connected stays
   * with an account that no longer exists.
   */
  welcome(link: Welcome, input: { name: string; password: string }): Promise<Answer<Account>>;
  byEmail(email: string): Account | undefined;
}

export interface Welcome {
  readonly email: string;
  readonly owner: boolean;
}

/** OWASP's scrypt setting with the least memory: a sign-in costs 16 MB, so a small server survives several at once. */
const COST = { N: 2 ** 14, r: 8, p: 5 } as const;
const KEY_BYTES = 32;

const stretch = (password: string, salt: Buffer): Promise<Buffer> =>
  new Promise((resolve, reject) => scrypt(password, salt, KEY_BYTES, COST, (err, key) => (err ? reject(err) : resolve(key))));

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString("base64url")}.${(await stretch(password, salt)).toString("base64url")}`;
}

async function passwordMatches(password: string, stored: string): Promise<boolean> {
  const [salt = "", key = ""] = stored.split(".");
  return timingSafeEqual(await stretch(password, Buffer.from(salt, "base64url")), Buffer.from(key, "base64url"));
}

const tidyEmail = (raw: string): string | null => {
  const read: Outcome<string | null> = bookerEmail(raw);
  return read.ok && read.value ? read.value.toLowerCase() : null;
};
const tidyName = (raw: string): string | null => {
  try {
    return requireDisplayText(raw, { field: "name", maxLength: MAX_NAME });
  } catch {
    return null;
  }
};
const passwordFits = (password: string) => password.length >= MIN_PASSWORD && password.length <= MAX_PASSWORD;

export const readAccounts = (path: string): readonly Account[] => [...openRows(path).now().values()];

export function openAccounts(path: string): Accounts {
  const rows = openRows(path);
  // Accounts that cannot be read stop the server here, and not at somebody's sign-in.
  rows.now();
  const find = (email: string) => [...rows.now().values()].find((a) => a.email === email);
  const save = (account: Account): Account => {
    const replaced = find(account.email);
    rows.change([[account.id, account]], replaced && replaced.id !== account.id ? [replaced.id] : []);
    return account;
  };
  // Compared against when nobody has that email, so that the answer takes as long either way.
  const nobody = hashPassword(crypto.randomUUID());

  return {
    get: (id) => rows.now().get(id),
    signedInAs(wanted) {
      const account = rows.now().get(wanted.split(".")[0] ?? "");
      return account && signInId(account) === wanted ? account : undefined;
    },
    byEmail: (email) => find(email.trim().toLowerCase()),

    async signUp({ email: rawEmail, name: rawName, password }) {
      const [email, name] = [tidyEmail(rawEmail), tidyName(rawName)];
      if (!email) return no("email");
      if (!name) return no("name");
      if (!passwordFits(password)) return no("password");
      if (find(email)) return no("taken");
      if (rows.now().size >= MAX_ACCOUNTS) return no("full");
      const passwordHash = await hashPassword(password);
      // Asked again: another sign-up with this email may have finished while this one was hashing.
      if (find(email)) return no("taken");
      const now = Date.now();
      return { ok: true, value: save({ id: ulid(), email, name, passwordHash, owner: false, createdAt: now, passwordAt: now }) };
    },

    async signIn({ email, password }) {
      const account = find(email.trim().toLowerCase());
      const fits = password.length <= MAX_PASSWORD && (await passwordMatches(password, account?.passwordHash ?? (await nobody)));
      return account && fits ? { ok: true, value: account } : no("wrong");
    },

    async welcome({ email, owner }, { name: rawName, password }) {
      const name = tidyName(rawName);
      if (!name) return no("name");
      if (!passwordFits(password)) return no("password");
      const before = find(email);
      const passwordHash = await hashPassword(password);
      // Two people opening one link at once: the second finds the password newer than the link.
      if (find(email)?.passwordAt !== before?.passwordAt) return no("link");
      const now = Date.now();
      const kept = before && (before.owner || !owner) ? before : { id: ulid(), owner, createdAt: now };
      return {
        ok: true,
        value: save({ ...kept, email, name, passwordHash, passwordAt: Math.max(now, (before?.passwordAt ?? 0) + 1) }),
      };
    },
  };
}

// A welcome link carries everything it needs, signed with the site's secret, so nothing has to be
// stored to make one. It names the password it replaces, and so works once.

const WelcomePayload = z.object({ email: z.string(), owner: z.boolean(), until: z.number(), replaces: z.number().nullable() });
const WELCOME_MS = 24 * 3_600_000;

const seal = (payload: string, secret: string) => createHmac("sha256", secret).update(`welcome.v1.${payload}`).digest();

export function makeWelcome(input: { email: string; owner: boolean; accounts: readonly Account[]; secret: string; now: number }): string | null {
  const email = tidyEmail(input.email);
  if (!email) return null;
  const replaces = input.accounts.find((a) => a.email === email)?.passwordAt ?? null;
  const payload = Buffer.from(JSON.stringify({ email, owner: input.owner, until: input.now + WELCOME_MS, replaces })).toString("base64url");
  return `${payload}.${seal(payload, input.secret).toString("base64url")}`;
}

export function readWelcome(token: string, deps: { accounts: Pick<Accounts, "byEmail">; secret: string; now: number }): Welcome | null {
  const [payload = "", signature = ""] = token.split(".");
  const given = Buffer.from(signature, "base64url");
  const right = seal(payload, deps.secret);
  if (given.length !== right.length || !timingSafeEqual(given, right)) return null;
  const { email, owner, until, replaces } = WelcomePayload.parse(JSON.parse(Buffer.from(payload, "base64url").toString()));
  if (deps.now > until || (deps.accounts.byEmail(email)?.passwordAt ?? null) !== replaces) return null;
  return { email, owner };
}
