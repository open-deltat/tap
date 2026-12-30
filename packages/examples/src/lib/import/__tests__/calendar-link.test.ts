import { expect, test } from "bun:test";
import type { Fetched } from "../../public-fetch";
import { calendarUrl, readLink } from "../calendar-link";

// What the owner is told about the link they gave. Where it may lead has its tests in public-fetch.test.ts.

const answers = async (link: string, answer: Fetched) => {
  const asked: string[] = [];
  const read = await readLink(link, async (address) => {
    asked.push(address);
    return answer;
  });
  return { asked, read };
};
const page: Fetched = { ok: true, url: new URL("https://a.example/x.ics"), body: new Uint8Array([1]) };

test("webcal is https, and what stands around the link is left out", async () => {
  expect(calendarUrl(" webcal://a.example/x.ics ")?.href).toBe("https://a.example/x.ics");
  expect(await answers(" webcal://a.example/x.ics ", page)).toEqual({ asked: ["https://a.example/x.ics"], read: { ok: true, value: page.body } });
});

test.each(["http://a.example/x.ics", "https://a.example:8443/", "https://user:secret@a.example/", "https://127.0.0.1/", "file:///etc/passwd", "a.example/x.ics", "", `https://a.example/${"x".repeat(2_001)}`])("%s is no link to a calendar, and nothing is asked", async (link) => {
  expect(await answers(link, page)).toEqual({ asked: [], read: { ok: false, error: expect.stringContaining("not a link to a calendar") } });
});

test.each([
  [{ why: "address" }, "public address"],
  [{ why: "down" }, "Nothing answered"],
  [{ why: "slow" }, "too long to answer"],
  [{ why: "big" }, "larger than 8 MB"],
  [{ why: "status", status: 404 }, "may have been reset"],
  [{ why: "status", status: 503 }, "error (503)"],
  [{ why: "status", status: 200 }, "not read here"],
] as const)("%j is said in words", async (refused, words) => {
  expect((await answers("https://a.example/x.ics", { ok: false, ...refused })).read).toEqual({ ok: false, error: expect.stringContaining(words) });
});
