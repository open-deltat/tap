import { describe, expect, test } from "bun:test";
import type { Booking, DeltaT } from "@open-deltat/client";
import { HOLD_MS, heldBy, openHoldLine, type HoldAnswer } from "../hold-line";

const NOW = Date.now();
const START = Math.ceil(NOW / 3_600_000 + 1) * 3_600_000;
const slot = { start: START, end: START + 3_600_000 };

/** A Δt with one of each place, which says what happened to it in order. */
function deltat() {
  const held = new Map<string, string>();
  const log: string[] = [];
  let next = 0;
  const holds = {
    placeMany: async (rows: { resourceId: string }[]) => {
      await Bun.sleep(1);
      if (rows.some((r) => [...held.values()].includes(r.resourceId))) throw new Error("conflict");
      return rows.map(({ resourceId }) => {
        const id = `hold${(next += 1)}`;
        held.set(id, resourceId);
        log.push(`hold ${resourceId}`);
        return { id };
      });
    },
    release: async (id: string) => {
      await Bun.sleep(1);
      log.push(`release ${held.get(id)}`);
      held.delete(id);
    },
    commitMany: async (ids: string[]) => {
      for (const id of ids) {
        if (!held.has(id)) throw new Error("the hold is gone");
        log.push(`book ${held.get(id)}`);
        held.delete(id);
      }
      return { bookingIds: ids.map((id) => `booking of ${id}`) };
    },
  };
  return { dt: { holds } as unknown as Pick<DeltaT, "holds">, held, log };
}

function visitor({ dt }: { dt: Pick<DeltaT, "holds"> }) {
  const answers: HoldAnswer[] = [];
  const booked: Booking[] = [];
  const spent: number[] = [];
  let now = NOW;
  const line = openHoldLine({ dt, spend: (n) => void spent.push(n), send: (a) => void answers.push(a), onHeld: () => {}, onBooked: (b) => void booked.push(...b), now: () => now });
  return { ...line, answers, booked, spent, wait: (ms: number) => void (now += ms) };
}

describe("what one page holds", () => {
  test("picking something else moves the hold, also when the clicks come faster than the answers", async () => {
    const server = deltat();
    const me = visitor(server);
    await Promise.all([me.take({ type: "hold", places: ["d1"], ...slot, ask: 1 }), me.take({ type: "hold", places: ["d2"], ...slot, ask: 2 }), me.take({ type: "hold", places: ["d2"], ...slot, ask: 3 })]);
    expect(server.log).toEqual(["hold d1", "hold d2", "release d1"]);
    expect(me.answers).toEqual([1, 2, 3].map((ask) => ({ type: "held", forMs: HOLD_MS, ask })));
    expect([...server.held.values()]).toEqual(["d2"]);
  });

  test("a second table is held on top of the first, for as long as the first still is", async () => {
    const server = deltat();
    const me = visitor(server);
    await me.take({ type: "hold", places: ["d1"], ...slot, ask: 1 });
    me.wait(60_000);
    await me.take({ type: "hold", places: ["d1", "d2"], ...slot, ask: 2 });
    expect(me.answers.at(-1)).toEqual({ type: "held", forMs: HOLD_MS - 60_000, ask: 2 });
    expect(me.spent).toEqual([1, 1]);
    await me.take({ type: "hold", places: ["d2"], ...slot, ask: 3 });
    expect(me.answers.at(-1)).toEqual({ type: "held", forMs: HOLD_MS, ask: 3 });
    expect(server.log).toEqual(["hold d1", "hold d2", "release d1"]);
  });

  test("another time moves all of it", async () => {
    const server = deltat();
    const me = visitor(server);
    await me.take({ type: "hold", places: ["d1", "d2"], ...slot });
    await me.take({ type: "hold", places: ["d1", "d2"], start: slot.end, end: slot.end + 3_600_000 });
    expect(server.log).toEqual(["hold d1", "hold d2", "release d1", "release d2", "hold d1", "hold d2"]);
    expect(server.held.size).toBe(2);
  });

  test("when somebody else has the second table the first stays held, and half of it is never booked", async () => {
    const server = deltat();
    await visitor(server).take({ type: "hold", places: ["d1"], ...slot });
    const me = visitor(server);
    await me.take({ type: "hold", places: ["d2"], ...slot, ask: 1 });
    await me.take({ type: "hold", places: ["d2", "d1"], ...slot, ask: 2 });
    expect(me.answers.at(-1)).toEqual({ type: "error", message: "conflict", ask: 2 });
    expect([...server.held.values()]).toEqual(["d1", "d2"]);
    await me.take({ type: "confirm", ask: 3 });
    expect(me.answers.at(-1)?.type).toBe("error");
    expect(me.booked).toEqual([]);
    // Without the one that is gone, it goes on.
    await me.take({ type: "hold", places: ["d2"], ...slot, ask: 4 });
    await me.take({ type: "confirm", ask: 5 });
    expect(me.booked.map((b) => b.resourceId)).toEqual(["d2"]);
  });

  test("a hold becomes the booking without being given up in between", async () => {
    const server = deltat();
    const me = visitor(server);
    await me.take({ type: "hold", places: ["d1", "d2"], ...slot });
    await me.take({ type: "confirm", label: "Anna", ask: 2 });
    expect(server.log).toEqual(["hold d1", "hold d2", "book d1", "book d2"]);
    expect(me.booked.map(({ resourceId, label, start }) => ({ resourceId, label, start }))).toEqual(["d1", "d2"].map((resourceId) => ({ resourceId, label: "Anna", start: START })));
    expect(me.spent).toEqual([2, 1]);
    await me.close();
    expect(server.log).toHaveLength(4);
  });

  test("a page that closes gives everything back, also what was still on its way", async () => {
    const server = deltat();
    const me = visitor(server);
    void me.take({ type: "hold", places: ["d1"], ...slot, page: "page-of-the-visitor" });
    void me.take({ type: "hold", places: ["d2"], ...slot, page: "page-of-the-visitor" });
    await Bun.sleep(1);
    await me.close();
    expect(server.held.size).toBe(0);
    expect(heldBy("page-of-the-visitor").size).toBe(0);
  });

  test("only the page itself knows its own holds", async () => {
    const server = deltat();
    const me = visitor(server);
    await me.take({ type: "hold", places: ["d1"], ...slot, page: "page-of-the-visitor" });
    expect([...heldBy("page-of-the-visitor")]).toEqual([...server.held.keys()]);
    expect(heldBy("page-of-somebody-else").size).toBe(0);
    expect(heldBy(undefined).size).toBe(0);
    expect(JSON.stringify(me.answers)).not.toContain("hold1");
    await me.close();
  });

  test("a time or a number the example does not take is refused, and costs nothing", async () => {
    const me = visitor(deltat());
    await me.take({ type: "hold", places: ["d1"], start: NOW, end: NOW + 1_000 });
    await me.take({ type: "hold", places: Array.from({ length: 21 }, (_, i) => `t${i}`), ...slot });
    expect(me.answers.map((a) => a.type)).toEqual(["error", "error"]);
    expect(me.spent).toEqual([]);
  });
});
