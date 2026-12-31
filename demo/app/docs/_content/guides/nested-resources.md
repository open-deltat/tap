A resource can contain resources, which can contain more, up to 50 levels deep. That one relationship covers a practice with doctors, a hotel with rooms and a stadium with seats. Δt doesn't know which of these it is storing: a level means whatever you name it.

## A practice, its doctors and a room

```ts
const practice = await db.resources.create({ name: "Practice" });
const weber = await db.resources.create({ parentId: practice.id, name: "Dr. Weber" });
const kaya = await db.resources.create({ parentId: practice.id, name: "Dr. Kaya" });
const xray = await db.resources.create({ parentId: practice.id, name: "X-ray room" });

const hour = 3_600_000;
const monday = Date.UTC(2036, 0, 7);
const tuesday = monday + 24 * hour;

await db.rules.create([
  { resourceId: practice.id, start: monday + 7 * hour, end: monday + 19 * hour },
  { resourceId: practice.id, start: tuesday + 7 * hour, end: tuesday + 19 * hour },
  { resourceId: weber.id, start: monday + 8 * hour, end: monday + 12 * hour },
  { resourceId: kaya.id, start: tuesday + 13 * hour, end: tuesday + 18 * hour },
]);
```

The X-ray room has no hours of its own, so it is open whenever the practice is.

## What passes between the levels

| You do this | What happens |
|---|---|
| Open the parent | Children without hours of their own get the parent's hours |
| Give a child its own hours | They replace the inherited ones, and must lie inside the parent's |
| Close the parent for an hour | Every child is closed for that hour too |
| Shorten the parent's hours later | Children with their own hours keep them: change those as well |
| Book the parent | Nothing: the children stay free |
| Book a child | Nothing above it: the parent stays free |

**Open the parent first.** Hours for a child are refused with SQLSTATE `23514` while no level above it is open at that time. Parent and child can go in one `rules.create` call, parent first, as above. When a doctor adds a Saturday, open the practice on Saturday before you save it.

**To take the whole place, close the parent.** A private event is a rule with `blocking: true` on the restaurant. A booking on the restaurant would leave its tables free, and new hours for a table at that time would be refused.

## When is anyone free?

Ask for all the doctors at once, and say that one is enough:

```ts
const doctors = [weber.id, kaya.id];
const anyone = await db.availability.getCombined({
  resourceIds: doctors,
  start: monday,
  end: tuesday + 24 * hour,
  minAvailable: 1,
});
// Monday 8:00 to 12:00, Tuesday 13:00 to 18:00
```

Leave `minAvailable` out and the answer is when all of them are free together, which is what an appointment that needs a doctor and a room asks for. Book both in one call, and either both are booked or neither is:

```ts
const at = { start: monday + 9 * hour, end: monday + 10 * hour };
await db.bookings.create([
  { resourceId: weber.id, ...at },
  { resourceId: xray.id, ...at },
]);
```

## Which level is what

| Business | Levels, from the top |
|---|---|
| Practice | Practice > doctors and shared rooms |
| Hotel | Hotel > room types, with the number of rooms as capacity |
| Hotel where guests pick a room | Hotel > room types > rooms |
| Restaurant | Restaurant > tables |
| Cinema | Cinema > screens > seats |
| Gym | Studio > classes, with the places as capacity |
| Parking | Garage > floors > zones, with the spots as capacity |

- **Sell each thing on one level only.** A hotel that takes bookings on the room type and on its rooms sells the same room twice, because neither level sees the other's bookings.
- **Add a level when people choose it by name or it has its own hours.** Things nobody tells apart are one resource with a [capacity](/docs/guides/capacity).
- **Nest what belongs to something, not what is used together.** A doctor who works in two rooms is beside the rooms, not above them.
- **Two businesses are two trees,** even when one person owns both.
- **Keep ratings, photos and addresses in your own database,** under the resource's id. Add them up along the tree there.

## When something comes up

| It happens | What to do |
|---|---|
| A doctor is ill | Close that doctor with a `blocking: true` rule. Appointments stay, so `bookings.get` tells you whom to call. |
| A doctor leaves | Close them, tell the patients, then delete. **Deleting a resource deletes its bookings and holds with it**, and nothing warns you. |
| A guest wants one room for the whole week | Ask with `getMany`. `getCombined` with `minAvailable: 1` also says yes when they would have to change rooms. |
| A match needs a hall that is sold in thirds | Book the three thirds in one call. Never sell the hall itself as well. |
| Two classes share a room | Make the room a resource and book it with each class. Classes under one studio don't block each other. |
| A car stays on the lift overnight | Don't put the lift under the workshop: it would close with it. Only the mechanic has working hours. |
| It rains on the terrace | Make the terrace a level of its own, and close that. |

Each of these is [a test against a real Δt](https://github.com/open-deltat/tap/tree/main/packages/client/integration/setups), one file per kind of business.

The calendars people create on this site have two levels: a calendar and its tables or seats, or a calendar and its people or rooms, each with hours of its own if they differ. [Create one](/new) for a practice, a salon or a garage in a minute. Deeper trees are for apps built with the SDK.
