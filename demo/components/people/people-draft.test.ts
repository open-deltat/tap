import { describe, expect, test } from "bun:test";
import { changeOf, fromArgs, fromItems, isUntouched, newPerson, toArgs, type PersonDraft } from "./people-draft";

const MORNING = { 1: [{ start: "09:00", end: "12:00" }] };
const saved = fromItems([
  { id: "a", name: "Ann", people: 1, priceCents: 4550, week: MORNING },
  { id: "b", name: "Room", people: 8, priceCents: null, week: null },
]);
const with_ = (key: string, patch: Partial<PersonDraft>) => saved.map((p) => (p.key === key ? { ...p, ...patch } : p));

describe("what is sent when a list is saved", () => {
  test("nothing for a list nobody changed", () => {
    expect(changeOf(saved, saved)).toEqual({ remove: [], change: [], add: [] });
  });

  test("only the field that was changed, so that another one changed elsewhere stays", () => {
    expect(changeOf(saved, with_("a", { name: "Anna" })).change).toEqual([{ who: "a", name: "Anna" }]);
    expect(changeOf(saved, with_("b", { week: MORNING })).change).toEqual([{ who: "b", week: MORNING }]);
  });

  test("going back to the calendar's hours and price", () => {
    expect(changeOf(saved, with_("a", { week: null, price: "" })).change).toEqual([{ who: "a", week: null, priceCents: null }]);
  });

  test("a price with a comma or a point comes to the same cents", () => {
    expect(changeOf(saved, with_("b", { price: "19,99" })).change).toEqual([{ who: "b", priceCents: 1999 }]);
    expect(changeOf(saved, with_("b", { price: "19.99" })).change).toEqual([{ who: "b", priceCents: 1999 }]);
  });

  test("somebody taken away and somebody new", () => {
    const now = [...saved.filter((p) => p.key !== "a"), { ...newPerson(), name: "Cleo" }];
    expect(changeOf(saved, now)).toEqual({ remove: ["a"], change: [], add: [{ name: "Cleo", week: null, priceCents: null, people: 1 }] });
  });
});

test("a new line is left out only while nothing at all is in it", () => {
  const line = newPerson();
  expect([line, { ...line, name: " " }, { ...line, name: "Cleo" }, { ...line, week: MORNING }, { ...line, price: "20" }, { ...line, people: "8" }].map(isUntouched)).toEqual([true, true, false, false, false, false]);
});

test("the call an example makes comes back unchanged from the form", () => {
  const call = [{ name: "Anna", weekly_hours: { monday: [{ from: "08:00", to: "12:00" }] } }, { name: "Room 1", people: 8, price: 20 }, { name: "Chris" }];
  expect(JSON.parse(JSON.stringify(toArgs(fromArgs(call))))).toEqual(call);
});
