import { expect, test } from "bun:test";
import { ANALYTICS_FILTER, ANALYTICS_FILTER_SCRIPT } from "./analytics";

type Payload = { url?: string; referrer?: string; title?: string };

test("the place someone searched near and the code of a claim link are not sent to analytics, and other addresses are untouched", () => {
  const page: Record<string, (type: string, payload: Payload) => Payload> = {};
  new Function("window", "location", ANALYTICS_FILTER_SCRIPT)(page, { origin: "https://delt.at" });
  const sent = (payload: Payload) => page[ANALYTICS_FILTER]?.("event", payload);

  expect(sent({ url: "/search?near=50.94%2C+6.96", referrer: "", title: "Search" })).toEqual({ url: "/search", referrer: "", title: "Search" });
  expect(sent({ url: "https://delt.at/b/x?day=2027-01-04", referrer: "https://delt.at/search?near=Cologne" })).toEqual({
    url: "https://delt.at/b/x?day=2027-01-04",
    referrer: "https://delt.at/search",
  });
  expect(sent({ url: "/claim#code", referrer: "https://delt.at/claim?utm_source=x#code" })).toEqual({ url: "/claim", referrer: "https://delt.at/claim" });
  expect(sent({ url: "/?utm_source=linkedin", referrer: "https://www.linkedin.com/" })).toEqual({ url: "/?utm_source=linkedin", referrer: "https://www.linkedin.com/" });
});
