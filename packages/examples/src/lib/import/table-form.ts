// The one form a table of bookings can have. Nothing in it is guessed: a length in lessons, a time
// without AM or PM or a note that says "now at 10:15" look like any other cell to a program, and a wrong
// guess sells a taken hour twice. Whoever can read such a table, the owner or their assistant, writes it
// in this form.

export const TABLE_COLUMNS = ["start", "end", "room", "name", "email", "note", "people"] as const;
export type TableColumn = (typeof TABLE_COLUMNS)[number];
export const REQUIRED_COLUMNS = TABLE_COLUMNS.slice(0, 4);

/** How a start and an end are written. */
export const TIME_EXAMPLE = "2027-01-05 08:00";

/** The headings and two rows to write over. */
export const tableTemplate = (): string =>
  [
    TABLE_COLUMNS,
    [TIME_EXAMPLE, "2027-01-05 09:30", "Court 1", "Example only: Anna Miller", "anna@example.com", "Brings her own racket", "2"],
    ["2027-01-05 22:30", "2027-01-06 00:15", "Court 2", "Example only: Ben Stone", "", "", ""],
  ]
    .map((row) => row.join(","))
    .join("\r\n");

/** What a person pastes to their assistant, beside a table in any other form. */
export const ASK_ASSISTANT =
  "Read this table of bookings and bring it over to my Δt calendar with import_calendar. Ask me whenever it is not clear what a length, AM or PM, a status or a note about a changed time means. Don’t guess, and list every row you leave out.";
