"use client";

import { FIELD } from "./controls";

export function ZoneSelect({ value, onChange, label }: { value: string | null; onChange: (zone: string) => void; label: string }) {
  const zones = Intl.supportedValuesOf("timeZone");
  return (
    <select aria-label={label} value={value ?? ""} onChange={(e) => onChange(e.target.value)} className={FIELD}>
      {value === null ? <option value="">Choose</option> : null}
      {/* A zone a file names under its older name is not on the browser's list. */}
      {[...new Set([...zones, ...(value === null ? [] : [value])])].sort().map((z) => (
        <option key={z} value={z}>
          {z.replaceAll("_", " ")}
        </option>
      ))}
    </select>
  );
}
