# How delt.at looks and moves

The model is the example restaurant: `packages/examples/src/examples/restaurant/`, at `/demos/restaurant`. When this page and the restaurant differ, the restaurant is right.

Institutional and precise, with one warm moment per page. White cards on a cool light grey, navy text, big tight headings, one strong green.

## What every page does

- **Ask only what the visitor cares about.** A guest says how many they are and when, and there is a table or there is not. Which table, the page finds out by itself. A plan to pick from is for places people pay for or want to choose: a seat at the stadium, in the cinema, on a plane. The owner's side always has the plan.
- **If Δt can do it, the page does it, at once.** What is picked is held in Δt from that click (`useHold`) and says so on the ticket, with the time that is left. What the page only suggests is not held.
- **Several things fit in one booking**, where the owner allows it, and all of them are booked or none. Where people pick, another click adds one and a click on a picked one takes it out.
- **If we have the data, show it as a picture** that needs no reading. Whoever looks for a second knows what is free, taken, held by somebody else, or theirs. An icon and a number instead of a word. The sentence is on hover and in the label ("6 seats, taken").
- What cannot be had fades: a taken seat, a time without room, a day on which so many do not fit. Never crossed out, never a page without a way on: the nearest times with room, else the nearest days.
- Friday to Sunday stand apart from the week. How full a day is, is seen on the day.
- "Live" stays on while somebody uses the page.
- **What somebody else holds or has booked shows at every time it overlaps**, with the time to reset, and not only at the time it begins. A table held from 5:30 to 7:00 is held at 6:00 too.
- **What the visitor picks is in the address** (`useAsked`, `useAddress`): day and time, people, length, room. A link or a reload shows the same. What is held stays out, because opening a link should not take a table from somebody else.
- The restaurant holds with `useHold`, pages of numbered seats with `useSeatHolds`. A place whose times differ by day gets the row of 14 days. Where a day has no room, the other times of that day come first, then other days.

## Colour

Only the `dt-*` tokens in `demo/app/globals.css`, which carry light and dark. No other hex value, except on the dark band.

| What | Token |
|---|---|
| page, card, recess | `canvas`, `surface`, `sunken` |
| text, second text, small print | `ink`, `ink-2`, `ink-3` |
| the one main button of a screen | `action` with `on-action` (`ACCENT_CTA`) |
| free, live | `accent`, as text `accent-ink` |
| what the visitor picked, and holds | `ink` with `on-ink` |
| somebody else is booking it | `held` (amber) |
| taken | grey, and faded to about a third |

- Colour is never the only sign: the shape says it too (a dashed line, a clock, a filled seat).
- Green covers little. A second button is white with a line, a third is text.
- The dark band (`band.webp`, navy to deep green, slanted foot) is for the top of a page with something live in it. One per page, never on forms, docs or lists.

## Type, shape, space

- Page title 2.5rem on a phone and 3.25rem on a desktop, bold, tracking -0.04em. Section title 1.75rem, bold, -0.03em. Text 15px, small text 13px, nothing under 12px except mono labels at 11px.
- Numbers are `tabular-nums`. Titles are `text-balance`.
- Corners: field or button in a card 8 (`rounded-lg`), card 12 (`rounded-xl`), dialog 16 (`rounded-2xl`). Buttons that act are pills. A corner inside another is never rounder than it.
- Shadows only `shadow-dt-surface` and `shadow-dt-float`. No card in a card: rooms and groups get a line, not a shadow.
- On a phone every target is at least 44px high and every field 16px. A section scrolls one way.

## Live data moves

Δt knows the moment something is booked or free again. Show that, and nothing else.

- Only what really happened moves. No invented visitors, no loops except the breathing dot.
- `useLiveChanges` says what changed by itself, `LiveLine` says it in words, `dt-ping` rings it once, `dt-tick` brings in the new number. Amber is taken, green is free again.
- Show the change in the picture itself: the wave rises, a seat turns.
- What the visitor did is not news to them. What they are looking at does not jump: `useKept` holds a suggestion while it is still free.
- One moment per page may be big: the booking. It has a version for reduced motion, like every other movement.

## Words

Plain, short, true. A button names what it does ("Reserve for 4"). When something is full, the nearest free times are the answer. No line that explains a picture: change the picture.

## What stays

- The wording, the order of sections and what a page can do. Merging or renaming a section counts as a change of wording. Shared components bring no new text to a page that did not have it.
- A page without something live gets no `LiveLine` and no band. Nothing is added to fill a gap.
- Leave alone: `/impressum`, `/embed-test`, code samples, structured data, and what `/embed/<id>` measures.

## Check

At 1440x900 and 390x844, light and dark: no sideways scroll, no console error, text contrast 4.5 or more, empty, full, long names and failed states looked at. Live pages with two browsers open: one books, the other sees it. Whatever is shown as free can be booked (`roomForTurnover` where there is a turnover).
