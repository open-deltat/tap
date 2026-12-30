import type { CsvColumns, CsvField } from "@open-deltat/examples/lib/import/read-csv";
import { FIELD } from "./controls";

const FIELDS: Readonly<Record<CsvField, string>> = {
  start: "When it starts, or the day",
  startTime: "Start time only",
  end: "When it ends, or the last day",
  endTime: "End time only",
  duration: "How long it is",
  wholeDay: "Whether it is all day",
  weekday: "Weekday",
  repeats: "How often it happens",
  name: "Name",
  firstName: "First name",
  lastName: "Last name",
  email: "Email",
  phone: "Phone",
  people: "Number of people",
  title: "What was booked",
  room: "Room, court or table",
  staff: "Who it is with",
  place: "Place",
  status: "Status",
  cancelled: "Whether it is cancelled",
  showAs: "Free or busy",
  id: "Booking number",
};
const ORDER = Object.keys(FIELDS) as CsvField[];

/** What each column of the owner's own table holds. Each meaning fits one column, so picking it moves it there. */
export function TableColumns({ headings, columns, onChange }: { headings: readonly string[]; columns: CsvColumns; onChange: (columns: CsvColumns) => void }) {
  return (
    <div className="flex flex-col gap-3">
      {headings.map((heading, i) => (
        <label key={i} className="grid gap-1 text-[14.5px] text-dt-ink sm:grid-cols-[1fr_1.2fr] sm:items-center sm:gap-5">
          <span className="truncate">{heading}</span>
          <select
            value={ORDER.find((f) => columns[f] === heading) ?? ""}
            onChange={(e) =>
              onChange(
                Object.fromEntries(
                  ORDER.flatMap((f) => {
                    const holds = f === e.target.value ? heading : columns[f] === heading ? undefined : columns[f];
                    return holds === undefined ? [] : [[f, holds]];
                  })
                )
              )
            }
            className={FIELD}
          >
            <option value="">Not needed</option>
            {ORDER.map((f) => (
              <option key={f} value={f}>
                {FIELDS[f]}
              </option>
            ))}
          </select>
        </label>
      ))}
    </div>
  );
}
