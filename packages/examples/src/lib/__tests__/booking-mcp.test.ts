import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerBookingTools } from "../booking-mcp";
import { createHoldBudget } from "../hold-budget";
import { ANNA, BEN, OWNER, T, annaContact, noPayments, setupMeetings } from "./meeting-fixtures";

const START = new Date(T).toISOString();

async function setup(opts: { mode?: "instant" | "request"; priceCents?: number; paid?: boolean } = {}) {
  const site = setupMeetings({ mode: opts.mode ?? "instant" });
  site.registry.updateOwned("cal1", OWNER, { priceCents: opts.priceCents ?? null });
  const budget = createHoldBudget();
  const as = async (principalId: string, contact: typeof annaContact | null = annaContact) => {
    const server = new McpServer({ name: "test", version: "0" });
    registerBookingTools(
      server,
      { ...site, payments: { ...noPayments, takesPayment: () => opts.paid ?? false }, budget, bookingBase: "https://book.example" },
      { principalId, contact: async () => contact }
    );
    const [mine, theirs] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0" });
    await Promise.all([server.connect(theirs), client.connect(mine)]);
    return async (name: string, args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name, arguments: { calendar_id: "cal1", ...args } });
      const [content] = result.content as { text: string }[];
      return { refused: result.isError === true, ...(JSON.parse(content?.text ?? "{}") as Record<string, string>) };
    };
  };
  return { ...site, as };
}

describe("an assistant books for the person it signed in as", () => {
  test("look, hold, book: the owner sees who, deltat does not", async () => {
    const { as, details, state } = await setup({ priceCents: 2400 });
    const call = await as(ANNA);
    const held = await call("hold_time", { start: START, expected_price_cents: 2400 });
    expect(held).toMatchObject({ refused: false, price: "24.00 EUR", written_by_owner: { name: "Simon's week" } });
    const booked = await call("book_time", { hold_id: held.hold_id, expected_price_cents: held.price_cents });
    expect(booked).toMatchObject({ refused: false, booked: true });
    expect(await details.get(booked.booking_id ?? "")).toMatchObject({ account: ANNA, name: annaContact.name, email: annaContact.email });
    expect(state.bookings[0]?.label).not.toContain("Anna");
  });

  test("a price that rose since the search is not held behind the person's back; one that fell is", async () => {
    const { as, state } = await setup({ priceCents: 2600 });
    const call = await as(ANNA);
    expect(await call("hold_time", { start: START, expected_price_cents: 2400 })).toMatchObject({ refused: true, message: expect.stringContaining("26.00 EUR") });
    expect(state.placed).toEqual([]);
    expect((await call("hold_time", { start: START, expected_price_cents: 3000 })).refused).toBe(false);
  });

  test("a price raised while the time was held is not booked until the person agrees to it", async () => {
    const { as, registry, state } = await setup({ priceCents: 2400 });
    const call = await as(ANNA);
    const held = await call("hold_time", { start: START });
    registry.updateOwned("cal1", OWNER, { priceCents: 9900 });
    expect(await call("book_time", { hold_id: held.hold_id, expected_price_cents: 2400 })).toMatchObject({ refused: true, message: expect.stringContaining("99.00 EUR") });
    expect(state.bookings).toEqual([]);
    expect((await call("book_time", { hold_id: held.hold_id, expected_price_cents: 9900 })).refused).toBe(false);
  });

  test("nobody books or releases somebody else's hold", async () => {
    const { as, state } = await setup();
    const held = await (await as(ANNA))("hold_time", { start: START });
    const ben = await as(BEN);
    expect((await ben("book_time", { hold_id: held.hold_id, expected_price_cents: 0 })).message).toContain("not open");
    expect((await ben("release_time", { hold_id: held.hold_id })).refused).toBe(true);
    expect(state.released).toEqual([]);
    expect((await (await as(ANNA))("release_time", { hold_id: held.hold_id })).refused).toBe(false);
    expect(state.released).toEqual([held.hold_id ?? ""]);
  });

  test("a sign-in without a name asks for one", async () => {
    const { as } = await setup();
    const call = await as(ANNA, null);
    const held = await call("hold_time", { start: START });
    expect((await call("book_time", { hold_id: held.hold_id, expected_price_cents: 0 })).message).toContain("your_name");
    expect((await call("book_time", { hold_id: held.hold_id, expected_price_cents: 0, your_name: "Anna" })).refused).toBe(false);
  });

  test("a paid time is the person's to pay, and a calendar with requests is asked, not booked", async () => {
    const paid = await (await setup({ priceCents: 2400, paid: true })).as(ANNA);
    expect((await paid("hold_time", { start: START })).message).toContain("https://book.example/b/cal1");
    const requests = await (await setup({ mode: "request" })).as(ANNA);
    expect((await requests("hold_time", { start: START })).refused).toBe(true);
    expect((await requests("find_times")).refused).toBe(true);
  });

  test("one account cannot hold a whole calendar", async () => {
    const { as } = await setup();
    const call = await as(ANNA);
    const answers = await Promise.all(Array.from({ length: 30 }, (_, i) => call("hold_time", { start: new Date(T + i * 1_800_000).toISOString() })));
    expect(answers.filter((a) => !a.refused).length).toBeLessThanOrEqual(2);
  });
});
