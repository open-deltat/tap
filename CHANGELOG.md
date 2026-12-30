# Changelog

All notable changes to `@open-deltat/client` are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Being pre-1.0, minor versions
may still carry breaking changes.

## [Unreleased]

### Changed
- **Breaking**: `expandRecurrence` now interprets `startTime` and `endTime` as wall-clock times in
  the pattern's IANA `timeZone` (new optional field, default `"UTC"`) instead of the process's
  local timezone. The same pattern now yields the same absolute segments on every machine, and
  wall times stay correct across DST transitions: a nonexistent spring-forward time shifts forward
  by the gap, and an ambiguous fall-back time resolves to the earlier instant.
- **Breaking**: `expandRecurrence` throws on malformed `startTime`/`endTime`/`fromDate`/`toDate`,
  on `endTime` equal to `startTime`, and on an unknown `timeZone`, instead of silently expanding
  to an empty or host-dependent schedule.

### Added
- `expandRecurrence` can be imported from `@open-deltat/client/recurrence`, without the connection code,
  so a browser can turn local hours into instants the same way the server does.
- `holds.place`, `holds.placeMany`, `holds.commit`, `holds.commitMany` and `bookings.create` accept ids
  made by the caller, so a call whose answer was lost can be sent again without booking twice, and
  `holds.find(id)` and `bookings.find(id)` read one row back. The README shows the safe order. Ids left
  out are made by the client, as before. `find` needs a deltat newer than 0.5.0.
- `counterOffer(err).blockedBy` is `"hold"` or `"booking"`: a hold runs out, so waiting may help. Sent
  by a deltat newer than 0.5.0, absent from older ones.
- `holds.placeMany` and `holds.commitMany` hold several resources at once and book them, each all
  or none (a camera body, its lens and the crew). Each is one statement, deliberately never chunked,
  because the server makes a statement all-or-nothing and a sequence of them is not. Needs deltat
  0.4.0 for more than one row. `holds.place` is now `placeMany` of one, sending the same single row
  as before.
- `expandRecurrence` supports until-midnight windows (`endTime: "00:00"` or `"24:00"`) and
  overnight windows (an `endTime` before `startTime` rolls into the next day, e.g. 22:00 to
  02:00). These previously produced no segments, silently.

## [0.2.1] - 2026-07-02

The typed TypeScript SDK for [deltat](https://github.com/open-deltat/deltat), a time-allocation
database, over its PostgreSQL wire protocol. All times are Unix milliseconds over half-open
`[start, end)` intervals.

### Changed
- Renamed from `@open-tap/client` to `@open-deltat/client`, matching the `open-deltat` GitHub
  organization. The old `@open-tap/client` (0.2.0) is deprecated; install `@open-deltat/client`.

### Added
- `DeltaT` client: one connection exposing `resources`, `rules`, `bookings`, `holds`,
  `availability`, and `events`. Accepts connection options or an existing postgres `Sql`.
- `resources`: hierarchical `create` / `createMany` / `update` / `delete` / `get` (all, roots, or a
  parent's children), with per-resource capacity and buffer.
- `rules`: batch `create`, `update`, `delete`, `get`, and `replaceOpenHours` for cal.com-style
  weekly hours (new rules created before old ones are removed, so a failure never empties the
  schedule).
- `bookings` and `holds`: batch creation with all-or-nothing semantics, cancel/release, single and
  `getMany` reads. Holds carry an `expiresAt` and are reaped server-side.
- `availability`: single-resource `get`, `getCombined` across resources with `minAvailable` for
  "any k of N free", and per-resource `getMany`.
- `events.listen`: real-time LISTEN/NOTIFY subscriptions returning an unsubscribe function.
- `expandRecurrence`: expand a recurring pattern into concrete `[start, end)` rule segments at the
  edge, since the kernel stores only flat segments.

### Security
- All queries use positional (`$N`) parameters; caller ids and values are never spliced into SQL.

[Unreleased]: https://github.com/open-deltat/tap/compare/v0.2.1...HEAD
[0.2.1]: https://github.com/open-deltat/tap/releases/tag/v0.2.1
