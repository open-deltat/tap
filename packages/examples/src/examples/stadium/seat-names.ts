// A seat's name is its row letter and its number in the row ("D14"), and neighbours in a row share one
// ("D14–16"). A booking's label carries it, so a booked seat is drawn where it was picked.

import { cellAt, rowOf, type Section } from "./bowl";
import { TIERS } from "./structure";

const SEAT_MARKER = " · Seat ";

/** What a booking says it is for: "Lower Tier · Block 105 · Seat D14". A box has no seats to name. */
export function seatLabel(section: Section, stand: string, seats: string): string {
  return `${TIERS[section.ring].name} · ${stand}${section.isBox ? "" : `${SEAT_MARKER}${seats}`}`;
}

/** 0 → A, 25 → Z, 26 → AA. */
export function rowName(row: number): string {
  const rest = Math.floor(row / 26);
  return (rest > 0 ? rowName(rest - 1) : "") + String.fromCharCode(65 + (row % 26));
}

export function seatName(section: Section, cell: number): string {
  const { row, place } = rowOf(section, cell);
  return `${rowName(row)}${place + 1}`;
}

/** Neighbours in a row as one name with the seat in their middle: "D14–16". */
export function seatRuns(section: Section, cells: Iterable<number>): { cell: number; text: string }[] {
  const runs: number[][] = [];
  for (const cell of [...cells].sort((a, b) => a - b)) {
    const run = runs.at(-1);
    if (run && run[run.length - 1] === cell - 1 && rowOf(section, cell).place > 0) run.push(cell);
    else runs.push([cell]);
  }
  return runs.map((run) => {
    const last = run.length > 1 ? `–${rowOf(section, run[run.length - 1]).place + 1}` : "";
    return { cell: run[Math.floor((run.length - 1) / 2)], text: seatName(section, run[0]) + last };
  });
}

/** The seats a name stands for, none if there are no such seats here. */
export function cellsFromName(section: Section, name: string): number[] {
  const read = /^([A-Z]{1,2})([1-9]\d{0,3})(?:–([1-9]\d{0,3}))?$/.exec(name.trim());
  if (!read) return [];
  const row = [...read[1]].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0) - 1;
  const first = cellAt(section, row, Number(read[2]) - 1);
  const last = cellAt(section, row, Number(read[3] ?? read[2]) - 1);
  return first === null || last === null ? [] : Array.from({ length: last - first + 1 }, (_, i) => first + i);
}

export function cellsFromLabel(section: Section, label: string | null | undefined): number[] {
  if (section.isBox) return [0];
  const at = label?.lastIndexOf(SEAT_MARKER) ?? -1;
  return label && at >= 0 ? cellsFromName(section, label.slice(at + SEAT_MARKER.length)) : [];
}
