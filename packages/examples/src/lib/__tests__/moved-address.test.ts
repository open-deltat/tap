import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { openBookingDetailsStore } from "../booking-details";
import { openBookingPassStore } from "../booking-passes";
import { openGuestMail } from "../guest-mail";
import type { Mail } from "../mail-server";
import { openOpenHolds, type OpenHold } from "../open-holds";
import { openPurchaseStore } from "../purchases";
import { openSavedCardStore } from "../saved-cards";
import { openSellerAccountStore } from "../seller-accounts";
import { MIN, T, tmpPath } from "./meeting-fixtures";

// A site that signs people in by itself has its address in every account id. When the address changes,
// what was stored under the old one has to be found under the new one, in every store. The calendars
// and the meeting requests did that; the bookings did not, and everybody's "Your bookings" was empty.

const was = (id: string) => `https://old.example.org#${id}`;
const is = (id: string) => `https://new.example.org#${id}`;
const canonicalAccount = (account: string) => account.replace("https://old.example.org#", "https://new.example.org#");

/** A file from before the change. */
function stored(name: string, content: unknown): string {
  const path = tmpPath(`moved_${name}_${crypto.randomUUID()}`);
  writeFileSync(path, JSON.stringify(content));
  return path;
}

test("bookings are still in the list of whoever made them, and a visitor's in nobody's", async () => {
  const row = { bookingId: "b1", calendarId: "court", account: was("greta"), name: "Greta", email: null, note: null, source: "web", createdAt: T };
  const path = stored("details", { version: 1, rows: [row, { ...row, bookingId: "b2", account: null }] });
  const details = openBookingDetailsStore(path, { canonicalAccount });
  expect((await details.forAccount(is("greta"))).map((d) => d.bookingId)).toEqual(["b1"]);
  expect((await details.get("b2"))?.account).toBeNull();
});

test("an open hold is still theirs, and counts towards their two", () => {
  const hold = { holdId: "h1", calendarId: "court", start: T, end: T + 60 * MIN, expiresAt: T, account: was("greta"), more: [] };
  const path = stored("holds", { rows: [hold, { ...hold, holdId: "h2" }, { ...hold, holdId: "h3", account: null }] });
  const holds = openOpenHolds(path, { now: () => T - MIN, canonicalAccount });
  expect(holds.get("h1")?.account).toBe(is("greta"));
  expect(holds.get("h3")?.account).toBeNull();
  const another: OpenHold = { ...hold, holdId: "h4", account: is("greta"), label: "ref_4", heldAt: T, cancel: { kind: "always" }, isPaying: false };
  expect(holds.open(another)).toMatchObject({ ok: false, why: "site" });
});

test("what they paid is still theirs", () => {
  const paid = {
    id: "h1",
    calendarId: "court",
    start: T,
    end: T + 60 * MIN,
    holdExpiresAt: T,
    account: was("greta"),
    seller: "acct_test",
    amountCents: 2400,
    currency: "EUR",
    label: "ref_0000000000000001",
    booker: null,
    page: { title: "Court 1", when: "Monday", returnUrl: "https://old.example.org/b/court" },
    createdAt: T,
    state: { kind: "paid", paymentId: "pi_1", bookingId: "b1" },
  };
  expect(openPurchaseStore(stored("purchases", { rows: [paid] }), { canonicalAccount }).forAccount(is("greta"))).toHaveLength(1);
});

test("a pass is still theirs to book with, with the hold they placed", () => {
  const pass = {
    id: "p1",
    tokenHash: "0".repeat(64),
    calendarId: "court",
    createdBy: was("olivia"),
    label: null,
    from: T,
    to: T + 600 * MIN,
    lengthsMinutes: [60],
    uses: 1,
    createdAt: T,
    expiresAt: T + 600 * MIN,
    state: { status: "active", usesLeft: 1 },
    claim: { principal: was("greta"), name: "Greta" },
    holds: [{ holdId: "h1", start: T, end: T + 60 * MIN, expiresAt: T + 5 * MIN, placedBy: was("greta"), outcome: { status: "live" } }],
    audit: [{ at: T, action: "hold", principal: was("greta"), detail: null }],
  };
  const passes = openBookingPassStore(stored("passes", { version: 1, passes: [pass, { ...pass, id: "p2", tokenHash: "1".repeat(64), claim: null }] }), { canonicalAccount });
  expect(passes.claim("p1", { principal: is("greta"), name: "Greta" })).toMatchObject({
    createdBy: is("olivia"),
    holds: [{ holdId: "h1", placedBy: is("greta") }],
    audit: [{ principal: is("greta") }],
  });
  expect(passes.claim("p1", { principal: is("ben"), name: "Ben" })).toBeUndefined();
  expect(passes.get("p2")?.claim).toBeNull();
});

describe("where a person has one row, and used the site at the new address before it knew the old one", () => {
  test("the Stripe account that can be charged stays the owner's", () => {
    const ready = { owner: was("olivia"), accountId: "acct_ready", status: "ready" };
    const begun = { owner: is("olivia"), accountId: "acct_begun", status: "new" };
    const open = (rows: unknown[]) => openSellerAccountStore(stored("sellers", { rows }), { canonicalAccount });
    expect(open([ready]).get(is("olivia"))?.accountId).toBe("acct_ready");
    expect(open([ready, begun]).get(is("olivia"))?.accountId).toBe("acct_ready");
    expect(open([ready, { ...begun, status: "ready" }]).get(is("olivia"))?.accountId).toBe("acct_begun");
  });

  test("the saved card stays, so its owner can still remove it", () => {
    const saved = { account: was("greta"), customerId: "cus_1", setupId: null, card: { id: "pm_1", label: "Visa •••• 4242" }, on: true };
    const begun = { account: is("greta"), customerId: "cus_2", setupId: "cs_1", card: null, on: false };
    const cards = openSavedCardStore(stored("cards", { rows: [saved, begun] }), { canonicalAccount });
    expect(cards.get(is("greta"))).toEqual({ ...saved, account: is("greta") });
  });

  /** Olivia's outbox, with one message that waits, and what is sent from it. */
  function mailOf(accounts: Record<string, { email: string | null; when: string }>) {
    const label = "ref_0000000000000001";
    const row = {
      id: `owner:booked:${label}`,
      kind: "booked",
      label,
      calendarIds: ["court"],
      start: T,
      end: T + 60 * MIN,
      timezone: "Europe/Berlin",
      title: "Court 1",
      pageId: "court",
      reader: { who: "owner", owner: was("olivia"), guestName: "Greta", guestEmail: null, digest: null },
      createdAt: T,
      notBefore: T,
      giveUpAt: T + 600 * MIN,
      refusals: 0,
      copies: 0,
    };
    const sent: Mail[] = [];
    const dt = { bookings: { getMany: async () => ({ court: [{ id: "b1", resourceId: "court", start: T, end: T + 60 * MIN, label }] }) } };
    const path = stored("mail", { rows: [row], sent: [], accounts });
    /** As after a restart. */
    const open = () =>
      openGuestMail(path, {
        dt: dt as unknown as Parameters<typeof openGuestMail>[1]["dt"],
        site: "https://new.example.org",
        now: () => T,
        canonicalAccount,
        server: {
          from: "bookings@example.org",
          send: async (m) => {
            sent.push(m);
            return "sent";
          },
        },
      });
    return { mail: open(), open, sent };
  }

  test("a message that waits still reaches the owner", async () => {
    const { mail, sent } = mailOf({ [was("olivia")]: { email: "olivia@example.org", when: "daily" } });
    expect(mail.owners.get(is("olivia"))).toMatchObject({ email: "olivia@example.org", when: "daily" });
    await mail.run();
    expect(sent.map((m) => m.to)).toEqual(["olivia@example.org"]);
  });

  test("what the owner chose is not undone by the row that a sign-in at the new address made", () => {
    const { mail } = mailOf({ [was("olivia")]: { email: "olivia@example.org", when: "never" }, [is("olivia")]: { email: null, when: "each" } });
    expect(mail.owners.get(is("olivia"))).toMatchObject({ email: "olivia@example.org", when: "never" });
  });

  test("what the owner chooses at the new address stays after a restart, also what every account starts with", () => {
    const { mail, open } = mailOf({ [was("olivia")]: { email: "olivia@example.org", when: "never" } });
    mail.owners.choose(is("olivia"), "each");
    expect(open().owners.get(is("olivia"))).toMatchObject({ email: "olivia@example.org", when: "each" });
  });
});

test("the site itself reads every store that way", async () => {
  const path = stored("live_details", {
    version: 1,
    rows: [{ bookingId: "b1", calendarId: "court", account: was("greta"), name: "Greta", email: null, note: null, source: "web", createdAt: T }],
  });
  const holds = stored("live_holds", {
    rows: [{ holdId: "h1", calendarId: "court", start: T, end: T + 60 * MIN, expiresAt: Date.now() + 600 * MIN, account: was("greta"), more: [] }],
  });
  // In a process of its own: the stores are opened once, with the settings of that moment.
  const site = Bun.spawnSync(
    [
      process.execPath,
      "-e",
      `const { bookingDetails } = await import("./booking-details-live");
       const { openHolds } = await import("./open-holds-live");
       console.log(JSON.stringify([(await bookingDetails.get("b1"))?.account, openHolds.get("h1")?.account]));`,
    ],
    {
      cwd: `${import.meta.dir}/..`,
      env: {
        PATH: process.env.PATH,
        AUTH_ISSUER: "https://new.example.org",
        AUTH_CLIENT_ID: "site",
        AUTH_TRUSTED_ISSUERS: "https://old.example.org",
        IDENTITY_LINKS_PATH: tmpPath("moved_no_links"),
        BOOKING_DETAILS_PATH: path,
        OPEN_HOLDS_PATH: holds,
      },
    }
  );
  expect(JSON.parse(site.stdout.toString())).toEqual([is("greta"), is("greta")]);
});
