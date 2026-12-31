import { describe, expect, test } from "bun:test";
import { CITIES, placeFrom } from "../places";
import { checkListing, isListing, kindLabel, kindMatches, KIND_FILTERS, KIND_NAMES, MAX_PLACE_LENGTH } from "../listings";
import { openBookableRegistry } from "../public-bookables";
import { setOwnedCalendarListing } from "../owned-calendar-service";
import { putOnDisk, rowsOnDisk, textOnDisk } from "./database-fixtures";
import { ANNA, OWNER, tmpPath } from "./meeting-fixtures";

const COURT = { kind: "sport/tennis-court", place: "Court 1, Cologne", lat: 50.9375, lon: 6.9603 };
const COLOGNE = { lat: 50.94, lon: 6.96 };

function setup() {
  const path = tmpPath(`listings_${crypto.randomUUID()}`);
  const registry = openBookableRegistry(path);
  for (const id of ["court", "other"]) registry.register({ id, name: id, slotMinutes: 60, timezone: "Europe/Berlin", owner: OWNER });
  const list = (id = "court", owner = OWNER, listing: typeof COURT | null = COURT) => setOwnedCalendarListing({ registry }, { id, owner, listing });
  const found = () => registry.listedNear(COLOGNE, 100).map((f) => f.record.id);
  return { path, registry, list, found };
}

describe("listing a calendar for search", () => {
  test("a calendar is not in search until its owner lists it, and listing one lists only that one", () => {
    const { registry, list, found } = setup();
    expect(registry.get("court")?.listing).toBeNull();
    expect(found()).toEqual([]);
    expect(list().ok).toBe(true);
    expect(found()).toEqual(["court"]);
    expect(registry.get("other")?.listing).toBeNull();
  });

  test("taking it out removes it at once and deletes the place from the disk", () => {
    const { path, list, found } = setup();
    list();
    expect(textOnDisk(path)).toContain("Court 1");
    expect(list("court", OWNER, null).ok).toBe(true);
    expect(found()).toEqual([]);
    expect(textOnDisk(path)).not.toContain("Court 1");
  });

  test("someone else can neither list it, move it nor take it out, and a made-up id answers the same", () => {
    const { list, found, registry } = setup();
    const refusal = { ok: false, error: "You do not own this calendar." } as const;
    expect(list("court", ANNA)).toEqual(refusal);
    expect(list("nope", ANNA)).toEqual(refusal);
    expect(found()).toEqual([]);
    list();
    expect(list("court", ANNA, { ...COURT, lat: 0, lon: 0 })).toEqual(refusal);
    expect(list("court", ANNA, null)).toEqual(refusal);
    expect(found()).toEqual(["court"]);
    expect(registry.get("court")?.listing?.lat).toBe(50.938);
  });

  test("a deleted calendar is gone from search", () => {
    const { registry, list, found } = setup();
    list();
    expect(found()).toEqual(["court"]);
    registry.unregisterOwned("court", OWNER);
    expect(found()).toEqual([]);
  });

  test("moving it moves it in search", () => {
    const { registry, list, found } = setup();
    list();
    expect(found()).toEqual(["court"]);
    list("court", OWNER, { ...COURT, lat: 52.52, lon: 13.4 });
    expect(found()).toEqual([]);
    expect(registry.listedNear({ lat: 52.52, lon: 13.4 }, 1).map((f) => f.record.id)).toEqual(["court"]);
  });

  test("survives a restart; a listing this version cannot read leaves the calendar there but unlisted", () => {
    const { path, list } = setup();
    list();
    expect(openBookableRegistry(path).listedNear(COLOGNE, 5)).toHaveLength(1);
    putOnDisk(path, "court", JSON.parse(JSON.stringify(rowsOnDisk(path)[0]).replace("sport/tennis-court", "sport/quidditch")));
    const reopened = openBookableRegistry(path);
    expect(reopened.get("court")?.listing).toBeNull();
    expect(reopened.listedNear(COLOGNE, 5)).toEqual([]);
  });

  test("keeps the position to about 100 m and cleans the words", () => {
    expect(checkListing({ ...COURT, lat: 50.123456, lon: 6.987654, place: " Court‮ 1\n Cologne " })).toEqual({
      ok: true,
      value: { kind: "sport/tennis-court", place: "Court 1 Cologne", lat: 50.123, lon: 6.988 },
    });
  });

  test("refuses what is not a place or a kind", () => {
    for (const bad of [
      { kind: "sport" },
      { kind: "toString" },
      { place: "  " },
      { place: "x".repeat(MAX_PLACE_LENGTH + 1) },
      { lat: 90.1 },
      { lat: Number.NaN },
      { lon: -180.5 },
      { lon: Number.POSITIVE_INFINITY },
    ]) {
      expect(checkListing({ ...COURT, ...bad }).ok).toBe(false);
    }
  });

  test("every kind has words, belongs to its group and can be searched for", () => {
    for (const kind of KIND_NAMES) {
      expect(kindLabel(kind)).not.toBe(kind);
      expect(KIND_FILTERS.filter((f) => kindMatches(kind, f))).toEqual([kind.slice(0, kind.indexOf("/")), kind] as typeof KIND_FILTERS);
      expect(isListing({ ...COURT, kind })).toBe(true);
    }
  });
});

describe("where someone means", () => {
  test("a city by any of its names, in any case, without its accents", () => {
    for (const typed of ["Cologne", "köln", "KOLN", " Köln "]) expect(placeFrom(typed)).toEqual({ label: "Cologne", lat: 50.94, lon: 6.96 });
    expect(placeFrom("münchen")?.label).toBe("Munich");
  });

  test("coordinates as typed", () => {
    expect(placeFrom("50.94, 6.96")).toEqual({ label: "50.94, 6.96", lat: 50.94, lon: 6.96 });
    expect(placeFrom("-33.87,151.21")).toMatchObject({ lat: -33.87, lon: 151.21 });
  });

  test("anything else is not guessed at", () => {
    for (const typed of ["", " ", ",", "50.94", "50.94,", "91, 0", "0, 181", "1, 2, 3", "here", "NaN, NaN", "Cologne, 5"]) expect(placeFrom(typed)).toBeNull();
  });

  test("no two cities answer to one name", () => {
    for (const city of CITIES) for (const name of [city.name, ...(city.also ?? [])]) expect(placeFrom(name)?.label).toBe(city.name);
  });
});
