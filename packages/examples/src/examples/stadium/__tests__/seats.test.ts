import { describe, expect, test } from "bun:test";
import { SECTIONS } from "../bowl";
import { cellsFromLabel, cellsFromName, rowName, seatLabel, seatName, seatRuns } from "../seat-names";
import { bookedCells, fillOf, packCells, SEAT, seatStates, stillFree, unpackCells } from "../seat-states";

const stand = SECTIONS[4];
const box = SECTIONS[SECTIONS.length - 1];

describe("seat names", () => {
  test("lead back to the seat, for every seat of a stand", () => {
    for (let cell = 0; cell < stand.capacity; cell++) expect(cellsFromName(stand, seatName(stand, cell))).toEqual([cell]);
  });
  test("rows go on after Z", () => expect([0, 25, 26, 42].map(rowName)).toEqual(["A", "Z", "AA", "AQ"]));

  test("neighbours share one name, the end of one row and the start of the next do not", () => {
    const section = SECTIONS[0];
    const cell = (name: string) => cellsFromName(section, name)[0];
    const lastInA = section.rowCounts[0] - 1;
    expect(seatRuns(section, [cell("C6"), cell("C4"), cell("C5"), cell("C9")])).toEqual([{ cell: cell("C5"), text: "C4–6" }, { cell: cell("C9"), text: "C9" }]);
    expect(seatRuns(section, [lastInA, lastInA + 1]).map((r) => r.text)).toEqual([`A${lastInA + 1}`, "B1"]);
  });
  test("anything else is no seat", () => {
    for (const name of ["", "A0", "A999", "ZZ1", "a1", "A1 or so", "A1–999", "A5–2", "A1–B2"]) expect(cellsFromName(stand, name)).toEqual([]);
  });
  test("a label carries its seats at its end, and leads back to them", () => {
    const b1 = stand.rowCounts[0];
    expect(seatLabel(stand, "Block 105", "B2")).toBe("Lower Tier · Block 105 · Seat B2");
    expect(cellsFromLabel(stand, seatLabel(stand, "Block 105", "B2"))).toEqual([b1 + 1]);
    const [run] = seatRuns(stand, [b1 + 1, b1 + 2, b1 + 3]);
    expect(cellsFromLabel(stand, seatLabel(stand, "Block 105", run.text))).toEqual([b1 + 1, b1 + 2, b1 + 3]);
    expect(cellsFromLabel(stand, "Lower Tier · Block 105")).toEqual([]);
    expect(cellsFromLabel(stand, null)).toEqual([]);
    expect(cellsFromLabel(box, seatLabel(box, "Box 8", ""))).toEqual([0]);
  });
});

describe("who has which seat", () => {
  const at = (id: string, seat?: string) => ({ id, label: seat ? `Lower Tier · Block 105 · Seat ${seat}` : "Group" });

  test("a booking stands where it was picked, and one without a seat takes the first one left", () => {
    expect([...bookedCells(stand, [at("a"), at("b", "A1"), at("c", "A3")])]).toEqual([[0, "b"], [2, "c"], [1, "a"]]);
  });
  test("two bookings of the same seat are still two people", () => {
    expect(bookedCells(stand, [at("a", "A5"), at("b", "A5")]).size).toBe(2);
  });
  test("a group has all of its seats, but for the one somebody was faster with", () => {
    expect([...bookedCells(stand, [at("a", "A3"), at("b", "A2–4")])]).toEqual([[2, "a"], [1, "b"], [3, "b"]]);
    // The other way round it is the single guest who moves to the first free seat.
    expect([...bookedCells(stand, [at("b", "A2–4"), at("a", "A3")])]).toEqual([[1, "b"], [2, "b"], [3, "b"], [0, "a"]]);
  });
  test("nobody is drawn outside a full stand", () => {
    const everyone = seatRuns(stand, Array.from({ length: stand.capacity }, (_, cell) => cell)).map((run) => at(run.text, run.text));
    expect(bookedCells(stand, [...everyone, at("late"), at("later", "A1")]).size).toBe(stand.capacity);
  });
  test("seats arrive in the browser as they were sent", () => {
    for (const cells of [[], [0], [5], [0, 1, 2], [0, 2, 3, 9], [4, 5, 6, 1399]]) expect(unpackCells(packCells(cells))).toEqual(cells);
    expect(packCells([9, 3, 2, 0])).toEqual([0, 1, 1, 2, 5, 1]);
  });
  test("mine, taken, picked and free, and nothing where nothing is known", () => {
    const stands = SECTIONS.map((s) => (s === stand ? { mine: [0], taken: [1] } : null));
    const states = seatStates(stands, { section: stand, cells: new Set([1, 2]) });
    // A2 was picked and then booked by somebody else: it is theirs.
    expect([...states.slice(stand.firstSeat, stand.firstSeat + 4)]).toEqual([SEAT.mine, SEAT.taken, SEAT.picked, SEAT.free]);
    expect(states[0]).toBe(SEAT.unknown);
  });
  test("a picked seat that somebody booked is no longer picked, the others are", () => {
    const stands = SECTIONS.map((s) => (s === stand ? { mine: [0], taken: [1] } : null));
    const picked = { section: stand, cells: new Set([1, 2]) };
    expect(stillFree(picked, stands)).toEqual({ section: stand, cells: new Set([2]) });
    expect(stillFree(picked, null)).toBe(picked);
  });
  test("how full a stand is", () => {
    expect([1400, 700, 210, 0].map((n) => fillOf(n, 1400))).toEqual(["plenty", "filling", "nearly full", "full"]);
  });
});
