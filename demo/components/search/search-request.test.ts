import { describe, expect, test } from "bun:test";
import { SearchInput } from "@open-deltat/examples/lib/calendar-search";
import { askFrom, readForm, searchHref, widerSearches } from "./search-request";

const from = (address: string) => readForm(Object.fromEntries(new URL(address, "https://delt.at").searchParams));

describe("the search in the page's address", () => {
  test("no place yet is no search", () => {
    expect(askFrom(from("/search"))).toEqual({ state: "nothing asked" });
    expect(askFrom(from("/search?near=%20&km=5"))).toEqual({ state: "nothing asked" });
  });

  test("a full address becomes a question the search accepts", () => {
    const ask = askFrom(from("/search?near=k%C3%B6ln&km=25&kind=sport&when=day&day=2027-01-04&time=evening&price=12.50&people=4"));
    expect(ask).toEqual({
      state: "asked",
      near: "Cologne",
      query: { lat: 50.94, lon: 6.96, km: 25, kind: "sport", maxPriceCents: 1_250, people: 4, day: "2027-01-04", days: 1, from: "18:00", to: "24:00" },
    });
    if (ask.state === "asked") expect(SearchInput.safeParse(ask.query).success).toBe(true);
  });

  test("today is the calendar's today, and next 7 days starts there", () => {
    expect(askFrom(from("/search?near=Cologne&when=today"))).toMatchObject({ query: { day: null, days: 1 } });
    expect(askFrom(from("/search?near=Cologne"))).toMatchObject({ query: { day: null, days: 7, km: 10, kind: null, maxPriceCents: null } });
  });

  test("0 asks for free of charge, empty for any price", () => {
    expect(askFrom(from("/search?near=Cologne&price=0"))).toMatchObject({ query: { maxPriceCents: 0 } });
    expect(askFrom(from("/search?near=Cologne&price="))).toMatchObject({ query: { maxPriceCents: null } });
  });

  test("a made-up address falls back or says what is unclear, and never throws", () => {
    expect(from("/search?near=Cologne&km=9999&kind=constructor&when=toString&time=__proto__")).toMatchObject({ km: 10, kind: null, when: "week", time: "any" });
    expect(readForm({ near: ["a", "b"] }).near).toBe("");
    for (const address of ["/search?near=Atlantis", "/search?near=Cologne&price=cheap", "/search?near=Cologne&people=0", "/search?near=Cologne&people=2.5", "/search?near=Cologne&when=day"]) {
      expect(askFrom(from(address)).state).toBe("unclear");
    }
  });

  test("a search survives the trip through its own link", () => {
    const form = from("/search?near=50.94,+6.96&km=5&kind=sport/tennis-court&when=day&day=2027-01-04&time=morning&price=20&people=6");
    expect(from(searchHref(form))).toEqual(form);
  });
});

describe("what to try when nothing fits", () => {
  test("each offer loosens one thing and keeps the rest", () => {
    const form = from("/search?near=Cologne&km=10&kind=sport&when=today&time=evening&price=5");
    const offers = widerSearches(form);
    expect(offers.map((o) => o.label)).toEqual(["Within 25 km", "Next 7 days", "Any time of day", "Any price", "Any kind"]);
    expect(from(offers[0]?.href ?? "")).toEqual({ ...form, km: 25 });
    expect(from(offers[4]?.href ?? "")).toEqual({ ...form, kind: null });
  });

  test("the widest search has nothing left to loosen", () => {
    expect(widerSearches(from("/search?near=Cologne&km=100"))).toEqual([]);
  });
});
