// A seat's name is its row letter and its number in the row ("D14"). A booking's label carries it,
// so a booked seat is drawn where it was picked.

import { cellAt, rowOf, type Section } from "./bowl";

/** Stands between the section and the seat in a booking's label: "Lower Bowl · Sec 105 · Seat D14". */
export const SEAT_MARKER = " · Seat ";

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

export function cellFromName(section: Section, name: string): number | null {
  const read = /^([A-Z]{1,2})([1-9]\d{0,3})$/.exec(name.trim());
  if (!read) return null;
  const row = [...read[1]].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0) - 1;
  return cellAt(section, row, Number(read[2]) - 1);
}

export function cellFromLabel(section: Section, label: string | null | undefined): number | null {
  if (section.isBox) return 0;
  const at = label?.lastIndexOf(SEAT_MARKER) ?? -1;
  return label && at >= 0 ? cellFromName(section, label.slice(at + SEAT_MARKER.length)) : null;
}
