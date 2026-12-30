import Papa from "papaparse";
import type { Line } from "./understand";
import type { UnsureLine } from "./unsure";

/** A list as a table for a spreadsheet, for an owner who has hundreds of entries to go through. */
export function listFile(lines: readonly (Line | UnsureLine)[]): string {
  const rows = lines.map((l) => [l.when ?? "", l.what, l.in ?? "", ...("reason" in l ? [l.copied ? "copied" : "not copied", l.reason] : []), l.note ?? ""]);
  const headings = ["When", "What", "Where", ...(lines.some((l) => "reason" in l) ? ["Copied", "Why"] : []), "Note"];
  // Excel takes the first letters for another alphabet without the mark, and a name starting with "=" for a formula.
  return `\ufeff${Papa.unparse([headings, ...rows], { escapeFormulae: true })}`;
}
