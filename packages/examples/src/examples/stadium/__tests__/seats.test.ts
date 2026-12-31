import { describe, expect, test } from "bun:test";
import { SECTIONS } from "../bowl";
import { cellFromLabel, cellFromName, rowName, seatName, seatRuns } from "../seat-names";
import { bookedCells, fillOf, SEAT, seatStates } from "../seat-states";

const stand = SECTIONS[4];
const box = SECTIONS[SECTIONS.length - 1];

describe("seat names", () => {
  test("lead back to the seat, for every seat of a stand", () => {
    for (let cell = 0; cell < stand.capacity; cell++) expect(cellFromName(stand, seatName(stand, cell))).toBe(cell);
  });
  test("rows go on after Z", () => expect([0, 25, 26, 42].map(rowName)).toEqual(["A", "Z", "AA", "AQ"]));

  test("neighbours share one name, the end of one row and the start of the next do not", () => {
    const section = SECTIONS[0];
    const cell = (name: string) => cellFromName(section, name) ?? -1;
    const lastInA = section.rowCounts[0] - 1;
    expect(seatRuns(section, [cell("C6"), cell("C4"), cell("C5"), cell("C9")])).toEqual([{ cell: cell("C5"), text: "C4–6" }, { cell: cell("C9"), text: "C9" }]);
    expect(seatRuns(section, [lastInA, lastInA + 1]).map((r) => r.text)).toEqual([`A${lastInA + 1}`, "B1"]);
  });
  test("anything else is no seat", () => {
    for (const name of ["", "A0", "A999", "ZZ1", "a1", "A1 or so"]) expect(cellFromName(stand, name)).toBeNull();
  });
  test("a label carries the seat at its end", () => {
    expect(cellFromLabel(stand, "Lower Bowl · Sec 105 · Seat B2")).toBe(stand.rowCounts[0] + 1);
    expect(cellFromLabel(stand, "Lower Bowl · Sec 105")).toBeNull();
    expect(cellFromLabel(stand, null)).toBeNull();
    expect(cellFromLabel(box, "Premium Boxes · Box 8")).toBe(0);
  });
});

describe("who has which seat", () => {
  const at = (id: string, seat?: string) => ({ id, label: seat ? `Lower Bowl · Sec 105 · Seat ${seat}` : "Group" });

  test("a booking stands where it was picked, and one without a seat takes the first one left", () => {
    expect([...bookedCells(stand, [at("a"), at("b", "A1"), at("c", "A3")])]).toEqual([[0, "b"], [2, "c"], [1, "a"]]);
  });
  test("two bookings of the same seat are still two people", () => {
    expect(bookedCells(stand, [at("a", "A5"), at("b", "A5")]).size).toBe(2);
  });
  test("mine, taken, picked and free, and nothing where nothing is known", () => {
    const stands = SECTIONS.map((s) => (s === stand ? { mine: [0], taken: [1] } : null));
    const states = seatStates(stands, { section: stand, cells: new Set([1, 2]) });
    // A2 was picked and then booked by somebody else: it is theirs.
    expect([...states.slice(stand.firstSeat, stand.firstSeat + 4)]).toEqual([SEAT.mine, SEAT.taken, SEAT.picked, SEAT.free]);
    expect(states[0]).toBe(SEAT.unknown);
  });
  test("how full a stand is", () => {
    expect([1400, 700, 210, 0].map((n) => fillOf(n, 1400))).toEqual(["plenty", "filling", "nearly full", "full"]);
  });
});
