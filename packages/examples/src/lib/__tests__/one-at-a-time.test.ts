import { expect, test } from "bun:test";
import { oneAtATime } from "../one-at-a-time";

/** Work that ends when the test says so. */
function slowWork() {
  const runs: PromiseWithResolvers<void>[] = [];
  const ask = oneAtATime(() => {
    const run = Promise.withResolvers<void>();
    runs.push(run);
    return run.promise;
  });
  return { runs, ask };
}

test("however often it is asked during a run, it runs once more", async () => {
  const { runs, ask } = slowWork();
  const first = ask();
  const later = [ask(), ask(), ask()];
  expect(runs).toHaveLength(1);
  runs[0].resolve();
  await first;
  await Bun.sleep(0);
  expect(runs).toHaveLength(2);
  runs[1].resolve();
  await Promise.all(later);
  expect(runs).toHaveLength(2);
});

test("a question is answered by a run that began after it", async () => {
  const { runs, ask } = slowWork();
  void ask();
  let answered = false;
  const second = ask().then(() => {
    answered = true;
  });
  runs[0].resolve();
  await Bun.sleep(0);
  expect(answered).toBe(false);
  runs[1].resolve();
  await second;
  expect(answered).toBe(true);
});

test("a run that failed does not stop the next", async () => {
  const { runs, ask } = slowWork();
  const first = ask();
  const second = ask();
  runs[0].reject(new Error("Δt is away"));
  await expect(first).rejects.toThrow("Δt is away");
  runs[1].resolve();
  await second;
  const third = ask();
  runs[2].resolve();
  await third;
  expect(runs).toHaveLength(3);
});
