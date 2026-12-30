Δt knows which time is taken. It does not know who took it, what they paid or which ticket they get. That belongs in your own database, in one row per booking. This page shows the row, and how the two stay in step when something breaks halfway.

## One row per booking

Choose the booking's id when you hold the time, before there is a booking. It is the key of your row from then on.

```sql
CREATE TABLE booking_details (
  booking_id  text PRIMARY KEY,
  hold_id     text NOT NULL,
  calendar_id text NOT NULL,
  starts_at   bigint NOT NULL,
  ends_at     bigint NOT NULL,
  name        text,
  email       text,
  answers     jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now()
);
```

The hold and the booking need two different ids. Δt refuses a booking that has the id of its hold.

`name`, `email` and `answers` may be empty, because they arrive while the person fills in your form. The race for the time is over by then: Δt decided it when the hold was placed, and needed none of them.

## The four steps

This uses [postgres.js](https://github.com/porsager/postgres) for your database and the [client](/docs/sdk/quickstart) for Δt.

```ts
import type { DeltaT } from "@open-deltat/client";
import type { Sql } from "postgres";
import { ulid } from "ulid";

const MINUTES = 60_000;

// 1. Hold the time. Of many people at once, Δt lets one through.
export async function hold(db: DeltaT, sql: Sql, slot: { calendarId: string; start: number; end: number }) {
  const bookingId = ulid();
  const holdId = ulid();
  await db.holds.place({ id: holdId, resourceId: slot.calendarId, start: slot.start, end: slot.end, expiresAt: Date.now() + 10 * MINUTES });
  await sql`INSERT INTO booking_details (booking_id, hold_id, calendar_id, starts_at, ends_at)
            VALUES (${bookingId}, ${holdId}, ${slot.calendarId}, ${slot.start}, ${slot.end})`;
  return bookingId;
}

// 2. Save what you learn, whenever you learn it.
export async function save(sql: Sql, bookingId: string, d: { name?: string; email?: string; answers?: Record<string, string> }) {
  await sql`UPDATE booking_details SET name = COALESCE(${d.name ?? null}, name), email = COALESCE(${d.email ?? null}, email),
            answers = answers || ${sql.json(d.answers ?? {})} WHERE booking_id = ${bookingId}`;
}

// 3. Book. What you need is in your database before Δt is asked.
export async function book(db: DeltaT, sql: Sql, bookingId: string): Promise<"booked" | "incomplete" | "gone"> {
  const [row] = await sql`SELECT * FROM booking_details WHERE booking_id = ${bookingId}`;
  if (!row) return "gone";
  if (!row.name || !row.email) return "incomplete";
  try {
    await db.holds.commit(row.hold_id, { bookingId });
    return "booked";
  } catch (err) {
    // 42704: the hold is gone. Either it ran out, or an earlier try booked it and its answer was lost.
    if (!(err instanceof Error && "code" in err && err.code === "42704")) throw err;
    return (await isBooked(db, row)) ? "booked" : "gone";
  }
}

// 4. Every few minutes, remove the rows nobody finished.
export async function tidy(db: DeltaT, sql: Sql) {
  const rows = await sql`SELECT * FROM booking_details WHERE created_at < now() - interval '1 hour'`;
  for (const row of rows) {
    // The hold first. The other way round, one that is booked in between would look like neither.
    if ((await isHeld(db, row)) || (await isBooked(db, row))) continue;
    await sql`DELETE FROM booking_details WHERE booking_id = ${row.booking_id}`;
  }
}

const span = (row: Record<string, unknown>) => ({ start: Number(row.starts_at), end: Number(row.ends_at) });
const isHeld = async (db: DeltaT, row: Record<string, unknown>) =>
  (await db.holds.get(String(row.calendar_id), span(row))).some((h) => h.id === row.hold_id);
const isBooked = async (db: DeltaT, row: Record<string, unknown>) =>
  (await db.bookings.get(String(row.calendar_id), span(row))).some((b) => b.id === row.booking_id);
```

`tidy` looks at every old row, which is fine for thousands. With more, let it skip rows whose time has passed.

## What happens when something breaks

| It breaks | Then |
| --- | --- |
| after the hold, before the row | The hold runs out by itself. The time is free again. |
| while the form is being filled in | The hold runs out. `tidy` removes the row. |
| your database, before booking | `book` throws before it asks Δt. Nothing is booked. |
| Δt, or the line to it, while booking | Call `book` again with the same id. It says whether it was booked. |
| the person presses twice | Both answers are `booked`, and there is one booking. |

After your database was away, postgres.js itself can wait up to 20 seconds before it connects again, and refuses every call until then. Tell it to be quicker: `postgres(url, { backoff: () => 0.1 + Math.random() * 0.4 })`.

There is no moment in which a booking exists without its row. A row without a booking can exist for a while, so show a row as a booking only after `book` said `booked`, or after you found it in Δt.

## Taking money

Ask your payment provider to reserve the amount while the hold blocks the time, call `book`, and collect the money only when it says `booked`. If it says `gone`, release the amount. Nobody pays for a time they did not get.

## Tickets, prices, seats

Anything else gets its own table with the booking's id. Δt never hears about it, so you change these tables whenever you like, with your own migrations.

```sql
CREATE TABLE tickets (
  code       text PRIMARY KEY,
  booking_id text NOT NULL REFERENCES booking_details ON DELETE CASCADE,
  price_cents integer NOT NULL
);
```

Create the ticket after `book` said `booked`. If your server stops right then, a second call to `book` says `booked` again, so make creating the ticket safe to repeat.

## Cancelling

Cancel in Δt first with `db.bookings.cancel(bookingId)`, then delete or mark the row. If the second step is lost, the time is still free for the next person.

## Keep the id private

Whoever knows a booking's id could change its details. Keep it in the visitor's session, or check on every call that the booking is theirs.
