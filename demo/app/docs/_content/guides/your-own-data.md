Δt knows which time is taken. Who took it, what they paid and which ticket they get belongs in your own Postgres. Here is a small [Drizzle](https://orm.drizzle.team) schema for that. You copy it and it is yours: change it, and let Drizzle write your migrations. Δt never hears about it.

```bash
npx degit open-deltat/tap/packages/own-data/src src/own-data
npm install @open-deltat/client drizzle-orm ulid
```

Set `casing: "snake_case"` in `drizzle()` and in `drizzle.config.ts`. [Read the code on GitHub](https://github.com/open-deltat/tap/tree/main/packages/own-data/src).

## Pick what your business needs

Everybody needs `tables.ts` (calendars, orders, booked times), `orders.ts` and `try-each.ts`. One order can hold several times, such as four seats together. Take the add-ons you need and delete the others.

| Business | Add-ons |
| --- | --- |
| Meetings, interviews, parents' evenings | none |
| Hairdresser, massage, doctor, home repairs | `services` |
| Cinema, theatre, stadium, concert | `tickets`, `payments` |
| Flight, bus, ferry, guided tour | `tickets` with the passenger's name, `payments` |
| Restaurant | `parties` |
| Hotel, holiday flat, campsite | `parties`, `payments` |
| Yoga, gym, swimming pool | `credits`, `tickets` |
| Course, childcare | `tickets` with the child's name, `payments` |
| Tennis court, bowling lane, village hall | `parties`, `payments` |
| Car park, car wash, garage | `vehicles` |
| Bikes, tools, cameras, boats, cars for hire | `rentals`, `payments` |

What only you ask, such as an allergy or an arrival time, goes into the order's `answers`. Give it a column once you want to search by it.

## Use it

```ts
const shop = createOrders(deltat, db, {
  isReady: async (order) => (await db.$count(payments, eq(payments.orderId, order.id))) > 0,
  whenBooked: (tx, orderId, bookingIds) => giveTickets(tx, bookingIds),
  whenGone: (orderId) => releasePayments(db, provider, orderId),
});

const orderId = await shop.hold([seat14, seat15]); // both or none
await shop.save(orderId, { name, email, answers: { aisle: "yes" } }); // as often as you like
await shop.book(orderId); // "booked", "incomplete" or "gone"
await shop.cancel([bookingId]);
```

Run `shop.tidy()` every few minutes, and `collectPayments(db, provider)` if you take money.

## When something breaks

| It breaks | Then |
| --- | --- |
| while the form is being filled in | The hold runs out. `tidy` removes the order and releases its payment. |
| while booking | Call `book` again. It says whether it was booked. |
| after booking, before the tickets | The next `book` or `tidy` creates them, once. |
| while cancelling | `tidy` frees the time. |
| the person presses twice | One booking, one set of tickets. |

Money is reserved while the time is held and collected only after it is booked, so nobody pays for a time they did not get.

After your database was away, postgres.js can wait up to 20 seconds before it connects again. Use `postgres(url, { backoff: () => 0.1 + Math.random() * 0.4 })`.

Whoever knows an order's id could change it. Check on every call that the order belongs to the person asking.
