If you already take bookings somewhere, you don't have to type them in again. Give Δt the old calendar, check what it understood, and press one button. The bookings are copied, so nothing already sold can be sold again.

Do it at [delt.at/dashboard/import](/dashboard/import), or give your agent the link and ask it to bring the calendar over.

## What you can give it

- **A calendar link.** Any iCal link that starts with `https://` or `webcal://`. In Google Calendar it is the "Secret address in iCal format" in the calendar's settings. In Outlook you publish the calendar and take the ICS link.
- **An .ics file**, or the .zip that Google Calendar exports.
- **A CSV file** with one row for each booking, as most booking systems export it. The columns are guessed from their headings, and you can correct them.

A link is better than a file: it can be read again until the day you switch.

## What it works out, and what you check

| | Where it comes from |
| --- | --- |
| Opening hours | Guessed from when your bookings are, because an export doesn't say. With fewer than eight bookings it starts from Monday to Friday, 9 to 5 |
| Length of a new booking | The usual length of your bookings |
| Rooms, courts, tables | The room column or the calendars in the file. Each becomes a calendar, or a table on the plan of one calendar |
| Time zone | The file. If it names none, your browser's |

Two bookings at the same time where only one fits: all of that time stays taken, and you are shown which ones they are. Entries over whole days close the calendar, as for a holiday, unless you say otherwise. Cancelled entries and those marked as free time are left out, and you are told how many.

Repeating bookings are copied for the year ahead. One that goes on longer has to be entered again before then.

## The day you switch

Only one of the two calendars should take bookings at any time. So your calendar here stays closed until you say, and its booking page tells people so. You choose:

- **On a day.** With a link only. People keep booking in the old calendar, Δt reads it every hour, and once more shortly after midnight on that day before it opens. Stop the old calendar the evening before. If the last reading fails, or more than half the bookings are suddenly gone, the calendar stays closed and tells you why.
- **Later.** You open it yourself. With a file, add a newer export first.
- **Now.** The old calendar takes no more bookings.

Δt never writes to the old calendar, and it forgets the link when it opens.

## A newer export

Add it on the calendar's page. New bookings are added, those already here are recognised, and nothing is there twice. If bookings from before are missing in the new file, you decide whether they go. If somebody booked here at a time that the old calendar has sold as well, you see both and settle it with one of them.

## Through your agent

| Tool | What it does |
| --- | --- |
| `import_calendar` | Shows what it understood from a link or a file's text; with `create` it makes the calendars |
| `list_imports` | What you brought over, and when it was last read |
| `open_import` | Opens it, or moves the day |
| `undo_import` | Takes it back while it is not open yet |

Your agent gets times and numbers from these tools. The names in your old calendar are shown to you on your calendar and not to it.

## Limits

8 MB and 10,000 bookings still to come for one import, and 20 calendars for one account. Prices and the time kept free after a booking are not in an export, so set them afterwards.
