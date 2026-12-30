import { describe, expect, test } from "bun:test";
import { createOnce } from "../create-once";

const maker = () => {
  const state = { made: 0 };
  return { state, make: async () => ({ ok: true, id: ++state.made }) };
};

describe("creating once", () => {
  test("two at once under one key are made once, and both get it", async () => {
    const once = createOnce<{ ok: boolean; id: number }>();
    const { state, make } = maker();
    const [first, second] = await Promise.all([once("a", make), once("a", make)]);
    expect(first).toEqual(second);
    expect(state.made).toBe(1);
  });

  test("another key makes another", async () => {
    const once = createOnce<{ ok: boolean; id: number }>();
    const { state, make } = maker();
    await Promise.all([once("a", make), once("b", make)]);
    expect(state.made).toBe(2);
  });

  test("a refusal or a failure can be tried again", async () => {
    const once = createOnce<{ ok: boolean; id: number }>();
    const { make } = maker();
    expect(await once("a", async () => ({ ok: false, id: 0 }))).toEqual({ ok: false, id: 0 });
    await expect(once("a", async () => Promise.reject(new Error("deltat is down")))).rejects.toThrow("deltat is down");
    expect(await once("a", make)).toEqual({ ok: true, id: 1 });
  });

  test("a key is forgotten after an hour", async () => {
    const clock = { now: 0 };
    const once = createOnce<{ ok: boolean; id: number }>(() => clock.now);
    const { state, make } = maker();
    await once("a", make);
    clock.now = 3_600_000;
    await once("a", make);
    expect(state.made).toBe(2);
  });
});
