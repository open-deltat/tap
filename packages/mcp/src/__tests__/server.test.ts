import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { DeltaT } from "@open-deltat/client";

import { VERSION, createDeltatMcpServer } from "../server.js";

// Driven through a real MCP client over an in-memory transport rather than by calling the handlers
// directly, because the thing under test is what a model sees: the tool list, the descriptions it
// routes on, and the text that comes back. A unit test on the callback would not catch a tool that
// failed to register or a description that never shipped.

/** Records every call so a test can assert that nothing reached the database. */
function spyDeltaT(): { dt: DeltaT; calls: string[] } {
  const calls: string[] = [];
  const record =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push(name);
      return Promise.resolve(args.length ? {} : {});
    };
  const dt = {
    resources: { create: record("resources.create") },
    holds: {
      placeMany: record("holds.placeMany"),
      commitMany: record("holds.commitMany"),
      release: record("holds.release"),
      getMany: () => {
        calls.push("holds.getMany");
        return Promise.resolve({});
      },
    },
    bookings: {
      get: () => {
        calls.push("bookings.get");
        return Promise.resolve([]);
      },
      cancel: record("bookings.cancel"),
    },
    availability: {
      getCombined: () => {
        calls.push("availability.getCombined");
        return Promise.resolve([]);
      },
    },
    rules: { replaceOpenHours: record("rules.replaceOpenHours") },
  };
  return { dt: dt as unknown as DeltaT, calls };
}

async function connect(dt: DeltaT): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([
    createDeltatMcpServer(dt).connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return client;
}

const textOf = (result: { content?: unknown }): string => {
  const content = result.content;
  if (!Array.isArray(content)) return "";
  return content
    .map((c) => (typeof c === "object" && c !== null && "text" in c ? String(c.text) : ""))
    .join("");
};

describe("the booking verb a model reaches for", () => {
  test("book_slot is registered, so the model finds a tool instead of a dead end", async () => {
    const { dt } = spyDeltaT();
    const { tools } = await (await connect(dt)).listTools();
    expect(tools.map((t) => t.name)).toContain("book_slot");
  });

  test("book_slot refuses, names both real steps, and books nothing", async () => {
    const { dt, calls } = spyDeltaT();
    const client = await connect(dt);

    const result = await client.callTool({
      name: "book_slot",
      arguments: { calendar_id: "cal_1", start: "2026-06-01T09:00:00Z", end: "2026-06-01T09:30:00Z" },
    });

    // It must fail, or a model may read a soft "ok" as a confirmed booking.
    expect(result.isError).toBe(true);

    const text = textOf(result);
    expect(text).toContain("hold_slot");
    expect(text).toContain("commit_hold");
    // The refusal has to say plainly that nothing happened; "booked: false" is the field a model
    // is most likely to key on.
    expect(text).toContain('"booked":false');

    // The whole point: no write, and no read either. A stub that quietly placed a hold would be a
    // worse bug than the missing verb it replaces.
    expect(calls).toEqual([]);
  });

  test("every tool description tells the model when to reach for it", async () => {
    const { dt } = spyDeltaT();
    const { tools } = await (await connect(dt)).listTools();

    // The registry listing and the model's routing decision both read this text. A tool that ships
    // with a bare restatement of its own name is the reason agents pick the wrong one.
    for (const tool of tools) {
      expect(tool.description ?? "").toContain("Use this");
      expect((tool.description ?? "").length).toBeGreaterThan(80);
    }
  });

  test("a fault unrelated to the arguments does not invite a retry", async () => {
    // The regression: classify() defaulted to INVALID, which tells a model its arguments were
    // wrong. For a fault that has nothing to do with the arguments (a missing client method, a
    // dead connection) that is an invitation to loop forever, and on hold_slot every pass leaves
    // a live hold blocking the slot until the reaper expires it. This is exactly how a published
    // @open-deltat/client missing Holds.commit would have presented to an agent.
    const calls: string[] = [];
    const dt = {
      resources: { create: () => Promise.resolve({}) },
      holds: {
        placeMany: () => {
          calls.push("placeMany");
          return Promise.reject(new TypeError("dt.holds.commit is not a function"));
        },
        getMany: () => Promise.resolve({}),
      },
    } as unknown as DeltaT;

    const client = await connect(dt);
    const result = await client.callTool({
      name: "hold_slot",
      arguments: {
        calendar_ids: ["cal_1"],
        start: "2026-06-01T09:00:00Z",
        end: "2026-06-01T09:30:00Z",
      },
    });

    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toStartWith("INTERNAL:");
    expect(text).not.toContain("INVALID");
    expect(text).toContain("retrying the same call will not help");
  });

  test("an argument problem is still reported as INVALID, so a retry is worth making", async () => {
    // The other half: narrowing the default must not swallow genuine argument errors, or a model
    // loses the signal that fixing its input would work. A zoneless timestamp is the common case.
    const { dt } = spyDeltaT();
    const client = await connect(dt);
    const result = await client.callTool({
      name: "hold_slot",
      arguments: { calendar_ids: ["cal_1"], start: "2026-06-01T09:00", end: "2026-06-01T09:30" },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toStartWith("INVALID:");
  });

  test("a refused hold hands the model the times that would work", async () => {
    // The whole point of counter-offers: the model can offer an alternative in the same turn
    // instead of spending a round trip on find_slots. On a live call that round trip is silence.
    // Derived from the ISO strings rather than written as epoch literals, so the expectation
    // below cannot silently drift from the fixture.
    const wantedStart = Date.parse("2026-06-01T09:00:00Z");
    const altStart = Date.parse("2026-06-01T12:00:00Z");
    const refusal = Object.assign(new Error("span is already allocated"), {
      code: "40001",
      detail: JSON.stringify({
        deltat: 1,
        kind: "conflict",
        sqlstate: "40001",
        retry_same_span: true,
        reserved: false,
        as_of: wantedStart,
        requested: { start: wantedStart, end: wantedStart + 3_600_000 },
        schedule: "known",
        alternatives: [{ start: altStart, end: altStart + 3_600_000 }],
      }),
    });

    const dt = {
      holds: { placeMany: () => Promise.reject(refusal), getMany: () => Promise.resolve({}) },
    } as unknown as DeltaT;

    const client = await connect(dt);
    const result = await client.callTool({
      name: "hold_slot",
      arguments: {
        calendar_ids: ["cal_1"],
        start: "2026-06-01T09:00:00Z",
        end: "2026-06-01T10:00:00Z",
        timezone: "Europe/Berlin",
      },
    });

    expect(result.isError).toBe(true);
    const body = JSON.parse(textOf(result));
    expect(body.error).toBe("CONFLICT");
    expect(body.alternatives).toHaveLength(1);
    expect(body.alternatives[0].start).toBe("2026-06-01T12:00:00.000Z");
    // Rendered in the caller's zone, because this is the string the model reads out loud.
    expect(body.alternatives[0].start_local).toContain("2:00");
    // The triple that stops a model narrating "I moved you to 2pm".
    expect(body.booked).toBe(false);
    expect(body.held).toBe(false);
    expect(body.reserved).toBe(false);
    expect(body.next).toContain("NOT reserved");
  });

  test("a time outside opening hours is a CONFLICT, not an INTERNAL fault", async () => {
    // The regression this fixes: ClosedBySchedule matched none of the old message regexes, so a
    // request merely outside opening hours told the model "retrying will not help" and it
    // abandoned a booking it could have made by asking for a different time.
    // Message deliberately chosen to match NONE of the fallback regexes, so only the SQLSTATE
    // branch can classify it. With a realistic "outside open windows" message the fallback also
    // catches it, and the test would pass even with the 23514 case deleted; this version fails if
    // the SQLSTATE path regresses, which is the thing actually being fixed.
    const refusal = Object.assign(new Error("span [1000, 2000) rejected by schedule"), {
      code: "23514",
    });
    const dt = {
      holds: { placeMany: () => Promise.reject(refusal), getMany: () => Promise.resolve({}) },
    } as unknown as DeltaT;

    const client = await connect(dt);
    const result = await client.callTool({
      name: "hold_slot",
      arguments: { calendar_ids: ["cal_1"], start: "2026-06-01T03:00:00Z", end: "2026-06-01T04:00:00Z" },
    });

    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain("CONFLICT");
    expect(text).not.toContain("INTERNAL");
    expect(text).not.toContain("retrying the same call will not help");
  });

  test("a hold that lapsed reports EXPIRED, not NOT_FOUND", async () => {
    // A lapsed hold surfaces as 42704 (unknown id). Reporting that as NOT_FOUND would tell the
    // model it had the wrong calendar, when the truth is its hold expired and it should re-place.
    const refusal = Object.assign(new Error("not found: unknown hold 01ARZ"), { code: "42704" });
    const dt = {
      holds: { commitMany: () => Promise.reject(refusal) },
    } as unknown as DeltaT;

    const client = await connect(dt);
    const result = await client.callTool({
      name: "commit_hold",
      arguments: { hold_ids: ["01ARZ"] },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("EXPIRED");
  });

  test("a refusal with no alternatives keeps the plain shape older kernels produce", async () => {
    // Counter-offers can be switched off server-side, and a refusal with nothing free carries no
    // DETAIL at all. Both must still produce a readable error rather than an empty JSON husk.
    const refusal = Object.assign(new Error("span is already allocated"), { code: "40001" });
    const dt = {
      holds: { placeMany: () => Promise.reject(refusal), getMany: () => Promise.resolve({}) },
    } as unknown as DeltaT;

    const client = await connect(dt);
    const result = await client.callTool({
      name: "hold_slot",
      arguments: { calendar_ids: ["cal_1"], start: "2026-06-01T09:00:00Z", end: "2026-06-01T10:00:00Z" },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("CONFLICT: span is already allocated");
  });

  test("an unscheduled calendar is not reported as having no availability", async () => {
    const refusal = Object.assign(new Error("span is already allocated"), {
      code: "40001",
      detail: JSON.stringify({
        deltat: 1,
        kind: "conflict",
        sqlstate: "40001",
        retry_same_span: true,
        reserved: false,
        as_of: 1_700_000_000_000,
        requested: { start: 1_700_000_000_000, end: 1_700_003_600_000 },
        schedule: "unscheduled",
        alternatives: [],
      }),
    });
    const dt = {
      holds: { placeMany: () => Promise.reject(refusal), getMany: () => Promise.resolve({}) },
    } as unknown as DeltaT;

    const client = await connect(dt);
    const result = await client.callTool({
      name: "hold_slot",
      arguments: { calendar_ids: ["cal_1"], start: "2026-06-01T09:00:00Z", end: "2026-06-01T10:00:00Z" },
    });

    const body = JSON.parse(textOf(result));
    expect(body.schedule).toBe("unscheduled");
    expect(body.next).toContain("still accepts bookings");
  });

  describe("a refused hold says whether waiting could help, only when the server said what is in the way", () => {
    const wanted = Date.parse("2026-06-01T09:00:00Z");
    const HOUR = 3_600_000;
    const FREE =
      "These times were free a moment ago but are NOT reserved. Offer one, then call hold_slot on it before you tell anyone it is theirs.";
    const HELD = "The time you asked for is held, not booked. A hold runs out on its own, so that time may open again if you wait.";

    const refusedWith = async (detail: { blocked_by?: string; schedule?: string; alternatives: { start: number; end: number }[] }) => {
      const refusal = Object.assign(new Error("span is already allocated"), {
        code: "40001",
        detail: JSON.stringify({
          deltat: 1,
          kind: "conflict",
          sqlstate: "40001",
          retry_same_span: true,
          requested: { start: wanted, end: wanted + HOUR },
          schedule: "known",
          ...detail,
        }),
      });
      const dt = { holds: { placeMany: () => Promise.reject(refusal) } } as unknown as DeltaT;
      const result = await (await connect(dt)).callTool({
        name: "hold_slot",
        arguments: { calendar_ids: ["cal_1"], start: "2026-06-01T09:00:00Z", end: "2026-06-01T10:00:00Z" },
      });
      expect(result.isError).toBe(true);
      return textOf(result);
    };
    const alternatives = [{ start: wanted + 3 * HOUR, end: wanted + 4 * HOUR }];

    test("hold", async () => {
      expect(JSON.parse(await refusedWith({ blocked_by: "hold", alternatives }))).toMatchObject({
        blocked_by: "hold",
        next: `${FREE} ${HELD}`,
      });
    });

    test("booking", async () => {
      expect(JSON.parse(await refusedWith({ blocked_by: "booking", alternatives }))).toMatchObject({
        blocked_by: "booking",
        next: `${FREE} The time you asked for is booked. A booking does not run out, so waiting will not help.`,
      });
    });

    test("absent", async () => {
      const body = JSON.parse(await refusedWith({ alternatives }));
      expect(body).not.toHaveProperty("blocked_by");
      expect(body.next).toBe(FREE);
    });

    test("a hold with nothing else free is not a dead end: waiting is the way forward", async () => {
      expect(JSON.parse(await refusedWith({ blocked_by: "hold", alternatives: [] }))).toMatchObject({
        booked: false,
        alternatives: [],
        blocked_by: "hold",
        next: `No other free time was found nearby. ${HELD}`,
      });
    });

    test("a calendar without opening hours says it too", async () => {
      const body = JSON.parse(await refusedWith({ blocked_by: "hold", schedule: "unscheduled", alternatives: [] }));
      expect(body).toMatchObject({ schedule: "unscheduled", blocked_by: "hold" });
      expect(body.next).toContain("still accepts bookings");
      expect(body.next).toEndWith(HELD);
    });
  });

  test("the server reports the package version in the handshake", async () => {
    const pkg = await Bun.file(new URL("../../package.json", import.meta.url)).json();
    // VERSION is stated in server.ts because rootDir rules out importing package.json. This is the
    // assertion that keeps the two from drifting.
    expect(VERSION).toBe(pkg.version);
  });
});

// A kit is several calendars booked together: a camera body, its lens and the crew. The same three
// tools serve one calendar or many, so these tests pin the many case and what an agent reads back.
describe("kits", () => {
  const H = 3_600_000;
  const at = (iso: string) => Date.parse(iso);

  test("find_slots asks for the times when every calendar is free at once", async () => {
    const asked: unknown[] = [];
    const dt = {
      availability: {
        getCombined: (opts: unknown) => {
          asked.push(opts);
          return Promise.resolve([{ start: at("2026-06-01T12:00:00Z"), end: at("2026-06-01T15:00:00Z") }]);
        },
      },
    } as unknown as DeltaT;

    const result = await (await connect(dt)).callTool({
      name: "find_slots",
      arguments: { calendar_ids: ["body", "lens"], from: "2026-06-01T00:00:00Z", to: "2026-06-02T00:00:00Z" },
    });

    expect(asked).toEqual([
      { resourceIds: ["body", "lens"], start: at("2026-06-01T00:00:00Z"), end: at("2026-06-02T00:00:00Z"), minDuration: undefined },
    ]);
    expect(JSON.parse(textOf(result)).slots[0].start).toBe("2026-06-01T12:00:00.000Z");
  });

  test("hold_slot holds every calendar in one call and hands back every hold_id", async () => {
    const placed: unknown[] = [];
    const dt = {
      holds: {
        placeMany: (requests: { resourceId: string; start: number; end: number; expiresAt: number }[]) => {
          placed.push(requests.map((r) => r.resourceId));
          return Promise.resolve(requests.map((r, i) => ({ id: `h${i}`, ...r })));
        },
        // The server clamps each hold's expiry; the kit is only safe until the earliest one.
        getMany: () =>
          Promise.resolve({
            body: [{ id: "h0", expiresAt: at("2026-06-01T09:05:00Z") }],
            lens: [{ id: "h1", expiresAt: at("2026-06-01T09:04:00Z") }],
          }),
      },
    } as unknown as DeltaT;

    const result = await (await connect(dt)).callTool({
      name: "hold_slot",
      arguments: { calendar_ids: ["body", "lens"], start: "2026-06-01T10:00:00Z", end: "2026-06-01T11:00:00Z" },
    });

    expect(placed).toEqual([["body", "lens"]]);
    const body = JSON.parse(textOf(result));
    expect(body.hold_ids).toEqual(["h0", "h1"]);
    expect(body.expires_at).toBe("2026-06-01T09:04:00.000Z");
  });

  test("a refused kit hands the model times when every calendar is free, never the one refused", async () => {
    // deltat offers alternatives for one calendar, not for a kit, so without this the refusal is a
    // dead end (PRINCIPLES.md 4). The joint question is find_slots' own query.
    const wanted = at("2026-06-01T10:00:00Z");
    const refusal = Object.assign(new Error("span is already allocated"), { code: "40001" });
    const asked: unknown[] = [];
    const dt = {
      holds: { placeMany: () => Promise.reject(refusal) },
      availability: {
        getCombined: (opts: unknown) => {
          asked.push(opts);
          return Promise.resolve([
            { start: wanted, end: wanted + 2 * H }, // free when read, but just refused: not offered
            { start: wanted + 3 * H, end: wanted + 5 * H },
            { start: wanted + 24 * H, end: wanted + 26 * H },
            { start: wanted + 48 * H, end: wanted + 50 * H },
            { start: wanted + 72 * H, end: wanted + 74 * H },
          ]);
        },
      },
    } as unknown as DeltaT;

    const result = await (await connect(dt)).callTool({
      name: "hold_slot",
      arguments: { calendar_ids: ["body", "lens"], start: "2026-06-01T10:00:00Z", end: "2026-06-01T11:00:00Z" },
    });

    expect(asked).toEqual([
      { resourceIds: ["body", "lens"], start: wanted, end: wanted + 7 * 24 * H, minDuration: H },
    ]);
    const body = JSON.parse(textOf(result));
    expect(body.error).toBe("CONFLICT");
    expect(body.alternatives.map((a: { start: string }) => a.start)).toEqual([
      "2026-06-01T13:00:00.000Z",
      "2026-06-02T10:00:00.000Z",
      "2026-06-03T10:00:00.000Z",
    ]);
    expect(body.alternatives[0].end).toBe("2026-06-01T14:00:00.000Z");
    expect(body.retry_same_time).toBe(true);
    expect([body.booked, body.held, body.reserved]).toEqual([false, false, false]);
  });

  test("a kit refused for opening hours says retrying the same time will not help", async () => {
    const refusal = Object.assign(new Error("outside open windows"), { code: "23514" });
    const dt = {
      holds: { placeMany: () => Promise.reject(refusal) },
      availability: { getCombined: () => Promise.resolve([{ start: at("2026-06-02T09:00:00Z"), end: at("2026-06-02T17:00:00Z") }]) },
    } as unknown as DeltaT;

    const result = await (await connect(dt)).callTool({
      name: "hold_slot",
      arguments: { calendar_ids: ["body", "lens"], start: "2026-06-01T03:00:00Z", end: "2026-06-01T04:00:00Z" },
    });

    expect(JSON.parse(textOf(result)).retry_same_time).toBe(false);
  });

  test("a refused single calendar keeps deltat's own alternatives and asks no joint question", async () => {
    const refusal = Object.assign(new Error("span is already allocated"), { code: "40001" });
    const { dt, calls } = spyDeltaT();
    Object.assign(dt.holds, { placeMany: () => Promise.reject(refusal) });

    await (await connect(dt)).callTool({
      name: "hold_slot",
      arguments: { calendar_ids: ["cal_1"], start: "2026-06-01T09:00:00Z", end: "2026-06-01T10:00:00Z" },
    });

    expect(calls).not.toContain("availability.getCombined");
  });

  test("commit_hold books every hold in one call, and release_hold gives every one back", async () => {
    const committed: unknown[] = [];
    const released: string[] = [];
    const dt = {
      holds: {
        commitMany: (ids: string[], opts?: { label?: string }) => {
          committed.push({ ids, opts });
          return Promise.resolve({ bookingIds: ids.map((id) => `b_${id}`) });
        },
        release: (id: string) => {
          released.push(id);
          return Promise.resolve();
        },
      },
    } as unknown as DeltaT;
    const client = await connect(dt);

    const booked = await client.callTool({
      name: "commit_hold",
      arguments: { hold_ids: ["h0", "h1"], label: "Ana's shoot" },
    });
    expect(committed).toEqual([{ ids: ["h0", "h1"], opts: { label: "Ana's shoot" } }]);
    expect(JSON.parse(textOf(booked)).booking_ids).toEqual(["b_h0", "b_h1"]);

    await client.callTool({ name: "release_hold", arguments: { hold_ids: ["h2", "h3"] } });
    expect(released.sort()).toEqual(["h2", "h3"]);
  });
});
