import { describe, expect, test } from "bun:test";
import { SearchInput } from "@open-deltat/examples/lib/calendar-search";
import { askFrom, readForm, searchHref, widerSearches } from "./search-request";

const from = (address: string) => readForm(Object.fromEntries(new URL(address, "https://delt.at").searchParams));
const ALL_DAY = { from: 0, to: 1_440 };

describe("the search in the page's address", () => {
  test("no place yet is no search", () => {
    expect(askFrom(from("/search"))).toEqual({ state: "nothing asked" });
    expect(askFrom(from("/search?near=%20&km=5"))).toEqual({ state: "nothing asked" });
  });

  test("a full address becomes a question the search accepts", () => {
    const ask = askFrom(from("/search?near=k%C3%B6ln&km=25&kind=sport&when=day&day=2027-01-04&from=14:30&to=24:00&price=12.50&people=4"));
    expect(ask).toEqual({
      state: "asked",
      near: "Cologne",
      query: { lat: 50.94, lon: 6.96, km: 25, kind: "sport", maxPriceCents: 1_250, people: 4, day: "2027-01-04", days: 1, from: "14:30", to: "24:00" },
    });
    if (ask.state === "asked") expect(SearchInput.safeParse(ask.query).success).toBe(true);
  });

  test("links from before the hours could be chosen still ask for the same hours", () => {
    expect(askFrom(from("/search?near=Cologne&time=evening"))).toMatchObject({ query: { from: "18:00", to: "24:00" } });
    expect(askFrom(from("/search?near=Cologne&time=morning"))).toMatchObject({ query: { from: "00:00", to: "12:00" } });
    expect(askFrom(from("/search?near=Cologne&time=any"))).toMatchObject({ query: { from: "00:00", to: "24:00" } });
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
    expect(from("/search?near=Cologne&km=9999&kind=constructor&when=toString&time=__proto__&zone=Mars/Base")).toMatchObject({ km: 10, kind: null, when: "week", zone: "", ...ALL_DAY });
    for (const hours of ["from=18:00&to=14:00", "from=14:00&to=14:00", "from=14:07&to=18:00", "from=25:00&to=26:00", "from=14:00", "to=x"]) {
      expect(from(`/search?near=Cologne&${hours}`)).toMatchObject(ALL_DAY);
    }
    for (const day of ["9999-99-99", "2027-02-30", "2027-1-2", "tomorrow", "+275760-09-13"]) {
      expect(readForm({ near: "Cologne", when: "day", day }).day).toBe("");
    }
    expect(readForm({ near: ["a", "b"] }).near).toBe("");
    for (const address of ["/search?near=Atlantis", "/search?near=Cologne&price=cheap", "/search?near=Cologne&people=0", "/search?near=Cologne&people=2.5", "/search?near=Cologne&when=day"]) {
      expect(askFrom(from(address)).state).toBe("unclear");
    }
  });

  test("a search survives the trip through its own link", () => {
    const form = from("/search?near=50.94,+6.96&km=5&kind=sport/tennis-court&when=day&day=2027-01-04&from=09:30&to=12:00&price=20&people=6&zone=Europe/Berlin");
    expect(form).toMatchObject({ from: 570, to: 720, zone: "Europe/Berlin" });
    expect(from(searchHref(form))).toEqual(form);
  });
});

describe("what to try when nothing fits", () => {
  test("each offer loosens one thing and keeps the rest", () => {
    const form = from("/search?near=Cologne&km=10&kind=sport&when=today&time=evening&price=5");
    const offers = widerSearches(form);
    expect(offers.map((o) => o.label)).toEqual(["Any kind", "Within 25 km", "Any of the next 7 days", "Any time of day", "Any price"]);
    expect(offers[0]?.form).toEqual({ ...form, kind: null });
    expect(offers[1]?.form).toEqual({ ...form, km: 25 });
    expect(offers[3]?.form).toEqual({ ...form, ...ALL_DAY });
  });

  test("the widest search has nothing left to loosen", () => {
    expect(widerSearches(from("/search?near=Cologne&km=100"))).toEqual([]);
  });
});
