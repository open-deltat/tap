import { expect, test } from "bun:test";
import { canonicalPrincipalId, type AuthConfig } from "../../auth-config";
import { applyRelink, loadIdentityLinks, planRelink } from "../../identity-links";
import { openBookableRegistry } from "../../public-bookables";
import { createRateLimiter } from "../../rate-limit";
import { tmpPath } from "../../__tests__/meeting-fixtures";
import { setupPasses } from "../../__tests__/pass-fixtures";
import { createImportService } from "../import-service";
import { openImports, type ImportRecord } from "../imports";
import { openUnderway } from "../underway";

// The address people sign in at changes, and with it the id of every person. Their calendars know them
// under the new one, so the import has to as well: without it, the calendars would stay closed for good.

const OLD = "https://old-sign-in.test";
const NEW = "https://new-sign-in.test";
const at = (issuer: string, ...more: string[]): AuthConfig => ({
  ...{ issuer, clientId: "site", trustedIssuers: [issuer, ...more], extraAuthorizeParams: {} },
  ...{ authorizeUrl: issuer, tokenUrl: issuer, jwksUri: issuer, userinfoUrl: issuer },
});

/** The site on these files, as it starts with these settings. */
function siteOn(files: { registry: string; imports: string }, canonicalOwner: (owner: string) => string) {
  const { dt, details, stillTaken, calendars, payments, mail } = setupPasses();
  const registry = openBookableRegistry(files.registry, { canonicalOwner });
  const imports = openImports(files.imports, { canonicalOwner });
  const service = createImportService({
    ...{ dt, details, stillTaken, calendars, payments, mail, registry, imports },
    underway: openUnderway(`${files.imports}.underway`),
    limiter: createRateLimiter({ limit: 10, windowMs: 3_600_000 }),
    perDay: createRateLimiter({ limit: 10, windowMs: 86_400_000 }),
    fetchPublic: async () => ({ ok: false, why: "down" }),
    now: () => 2,
  });
  return { registry, imports, service };
}

function copied(owner: string) {
  const files = { registry: tmpPath(`moved_registry_${crypto.randomUUID()}`), imports: tmpPath(`moved_imports_${crypto.randomUUID()}`) };
  const { registry, imports } = siteOn(files, (o) => o);
  registry.register({ id: "c1", name: "Studio", slotMinutes: 30, timezone: "UTC", owner, notOpenYet: "old calendar" });
  const record: ImportRecord = {
    ...{ id: "i1", owner, createdAt: 1, name: "Studio", calendarIds: ["c1"], doing: null, saidYesTo: null, zone: "UTC", by: null, parts: [{ label: null, resourceIds: ["c1"] }] },
    ...{ wholeDays: "close", link: null, fingerprint: "f", until: "2037-01-01", repeats: false, untilChosen: false, readAt: 1, oldRows: null, unsure: [], free: [], guessed: [], textDeleted: false },
  };
  imports.put(record);
  return files;
}

test("the sign-in moves and its old address stays trusted: the import is still its owner's", async () => {
  const files = copied(`${OLD}#anna`);
  const { service } = siteOn(files, (owner) => canonicalPrincipalId(owner, at(NEW, OLD), new Map()));
  await service.finish();
  expect(service.list(`${NEW}#anna`)).toMatchObject([{ id: "i1", open: false, calendars: [{ id: "c1" }] }]);
});

test("the sign-in moves to another provider and the accounts are linked: the same", async () => {
  const files = copied(`${OLD}#anna`);
  const linksPath = tmpPath(`moved_links_${crypto.randomUUID()}`);
  const user = (sub: string) => [{ sub, email: "anna@example.com", emailVerified: true }];
  const plan = planRelink({ oldIssuer: OLD, newIssuer: NEW, oldUsers: user("anna"), newUsers: user("user_2"), existing: new Map(), ownsAnything: () => false, now: 1 });
  applyRelink({ linksPath, logPath: `${linksPath}.log`, plan, at: 1 });
  const links = loadIdentityLinks(linksPath);
  const { service } = siteOn(files, (owner) => canonicalPrincipalId(owner, at(NEW), links));
  await service.finish();
  expect(service.list(canonicalPrincipalId(`${NEW}#user_2`, at(NEW), links))).toMatchObject([{ id: "i1", open: false, calendars: [{ id: "c1" }] }]);
});

test("whatever goes wrong with the ids, the import is there again once that is put right, and goes with its calendars", async () => {
  const files = copied(`${OLD}#anna`);
  const wrong = siteOn(files, (owner) => owner);
  wrong.imports.put({ ...(wrong.imports.list()[0] as ImportRecord), owner: `${NEW}#anna` });
  await wrong.service.finish();
  expect([wrong.service.list(`${NEW}#anna`), wrong.imports.list().length]).toEqual([[], 1]);
  wrong.registry.unregisterOwned("c1", `${OLD}#anna`);
  await wrong.service.finish();
  expect(wrong.imports.list()).toEqual([]);
});
