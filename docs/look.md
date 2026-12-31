# How delt.at looks and moves

The model is the example restaurant: `packages/examples/src/examples/restaurant/`, at `/demos/restaurant`. When this page and the restaurant differ, the restaurant is right.

Institutional and precise, with one warm moment per page. White cards on a cool light grey, navy text, big tight headings, one strong green.

## Colour

Only the `dt-*` tokens in `demo/app/globals.css`, which carry light and dark. No other hex value, except on the dark band.

| What | Token |
|---|---|
| page, card, recess | `canvas`, `surface`, `sunken` |
| text, second text, small print | `ink`, `ink-2`, `ink-3` |
| the one main button of a screen | `action` with `on-action` (`ACCENT_CTA`) |
| free, live | `accent`, as text `accent-ink` |
| what the visitor picked | `ink` with `on-ink` |
| somebody else has or takes it | taken is grey, the moment it is taken is `held` (amber) |

- Colour is never the only sign: a word says it too ("Taken", "Full").
- Green covers little. A second button is white with a line, a third is text.
- The dark band (navy to deep green, slanted foot) is for the top of a page with something live in it. One per page, never on forms, docs or lists.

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
- Show the change in the picture itself: chairs fill, the wave rises, a seat turns.
- What the visitor did is not news to them. What they are looking at does not jump: `useKept` holds a suggestion while it is still free.
- One moment per page may be big: the booking. It has a version for reduced motion, like every other movement.

## Words

Plain, short, true. A button names what it does ("Reserve table D1"). When something is full, the nearest free times are the answer. No line that explains a picture: change the picture.

## What stays

- The wording, the order of sections and what a page can do. Merging or renaming a section counts as a change of wording. Shared components bring no new text to a page that did not have it.
- A page without something live gets no `LiveLine` and no band. Nothing is added to fill a gap.
- Leave alone: `/impressum`, `/embed-test`, code samples, structured data, and what `/embed/<id>` measures.

## Check

At 1440x900 and 390x844, light and dark: no sideways scroll, no console error, text contrast 4.5 or more, empty, full, long names and failed states looked at. Live pages with two browsers open: one books, the other sees it. Whatever is shown as free can be booked (`roomForTurnover` where there is a turnover).
