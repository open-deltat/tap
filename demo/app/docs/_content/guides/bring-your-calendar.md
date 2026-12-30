If you already take bookings somewhere, you don't have to type them in again. Give Δt the old calendar, check what it understood, and press one button. The bookings are copied, and their times cannot be sold again here.

Do it at [delt.at/dashboard/import](/dashboard/import), or give your agent the link and ask it to bring the calendar over.

## What you can give it

- **A calendar link.** Any iCal link that starts with `https://` or `webcal://`. In Google Calendar it is the "Secret address in iCal format" in the calendar's settings. In Outlook you publish the calendar and take the ICS link.
- **An .ics file**, or the .zip that Google Calendar exports.
- **A CSV file** with one row for each booking, as most booking systems export it, or a .zip with one for each room. The columns are guessed from their headings, and you can correct them.

A link is better than a file: Δt reads it again by itself when you switch over.

## What it works out, and what you check

| | Where it comes from |
| --- | --- |
| Opening hours | Guessed from when your bookings are, because an export doesn't say. With fewer than eight bookings it starts from Monday to Friday, 9 to 5 |
| Length of a new booking | The usual length of your bookings |
| Rooms, courts, tables | The room column or the calendars in the file. Each becomes a calendar, or a table on the plan of one calendar. One booking of two rooms takes both |
| How many fit at the same time | One, until you say more. In a class, raise it |
| Time zone | The file. If it names none, your browser's |

Nothing in the file is passed over without a word. Before anything is copied, Δt asks you about:

- **Anything that can be read two ways:** whether 03/04 is in March or April, whether a length of 1.5 means hours, which of two dates is the day of the booking.
- **Columns it doesn't use.** Each is named with an example, and you say that it can stay behind. Where one seems to change when a booking is, such as "30 min before", you say what it means.
- **Rows that happen more than once.** "Weekly until 30 March" or an end date months after the first lesson: you say every week, every two weeks, only once and so on, and each date is copied.
- **Status words it doesn't know.** For "Waiting list" or "Postponed" you say once whether such a booking takes its time.
- **Rooms that are not one room.** "Courts 1-3" is offered as Court 1, Court 2 and Court 3, and "All courts" as every court in the file. For "any" you can say that no room in particular is meant.

What Δt is not sure about is shown to you with its title or row, its time and the reason. Look at those under "not copied": that time can be booked here, so if it is taken, correct it in the old calendar or book it here yourself. A long list is summed up by reason, room and day, and you can download all of it as a table. Entries that were cancelled or marked as free time are left out, and you can look at each of them.

Two bookings at the same time where only one fits: all of that time stays taken, and you see which they are. Entries over whole days close the calendar, as for a holiday, unless you say otherwise.

Repeating bookings are copied for the year ahead, or until an earlier day that you pick, such as the end of your term. You see that day on the import and again when you switch over, where you can pick a later one. After it their times can be booked, so add a newer export before then. If a whole year is more than one account can bring over, Δt says which day is the last that fits.

## Switching over

Only one of the two calendars should take bookings at any time. So the copy stays closed, its booking page tells people so, and nothing opens by itself.

1. Stop your old calendar from taking bookings.
2. Press **Switch over now**. With a link, Δt reads the old calendar once more. With a file, add a newer export, or say that nothing changed.
3. Look at what is different since the copy: new, moved, changed and missing bookings, rooms with a new name, and entries Δt is not sure about, with names and times.
4. If entries are not copied, tick that you have looked through them. The calendar doesn't open before that.
5. Say yes, and the calendar opens. If anything changed in the old one while you were looking, even one name or one end time, nothing happens and you see the new differences first.

Δt never writes to the old calendar, and it forgets the link when it opens.

## A newer export later

Add it in the calendar's settings. You see the differences in the same way, bookings already here are recognised, and nothing is there twice. If bookings from before are missing in the new file, their time stays taken unless you free it. If somebody booked here at a time that the old calendar has sold as well, you see both and settle it with one of them.

## Through your agent

| Tool | What it does |
| --- | --- |
| `import_calendar` | Shows what it understood from a link or a file's text; with `create` it makes the copy, which stays closed |
| `list_imports` | What you brought over, and when it was last read |
| `switch_import` | Shows what changed in the old calendar since the copy. Called again with the `seen` token of that answer and the number of entries that are not copied, it opens the calendar, unless the old one changed in between |
| `undo_import` | Takes the copy back while it is not open yet |

Your agent sees the names and titles of entries that are in question: what changed, what is there twice, and what could not be read. It does not get the other names. It always gets the full number and what each kind is, and pages through a long list with `show`.

## Limits

8 MB for one file, 5,000 bookings still to come for all calendars that one account brings over, and 20 calendars for one account. Prices and the time kept free after a booking are not in an export, so set them afterwards.
