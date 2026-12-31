If you already take bookings somewhere, you don't have to type them in again. Give Δt the old calendar, check what it understood, and press one button. The bookings are copied, and their times cannot be sold again here.

Do it at [delt.at/dashboard/import](/dashboard/import), or give your agent the link and ask it to bring the calendar over.

## What you can give it

- **A calendar link.** Any iCal link that starts with `https://` or `webcal://`. In Google Calendar it is the "Secret address in iCal format" in the calendar's settings. In Outlook you publish the calendar and take the ICS link.
- **An .ics file**, or the .zip that Google Calendar exports.
- **A table of any kind, through your assistant.** An Excel list, a timetable, a photo of the book at the desk: see [Any other table](#any-other-table).
- **Our own table, filled in**, if you would rather type.
- **An export from Δt**, from another account or server. It says everything itself, so nothing is guessed: see [Take your calendars with you](/docs/guides/take-your-calendar).

A link is best: Δt reads it again by itself when you switch over.

## Any other table

Δt doesn't try to read tables. A length of "2" can be hours, "2:00" can be at night, and a note can say "NEW: 10:15!". A program that guesses gets some of those wrong, and then a taken hour is sold twice. An assistant such as Claude or ChatGPT can read the table and ask you.

[Connect it to your account](/new) once, give it the file, and say:

> Read this table of bookings and bring it over to my Δt calendar with import_calendar. Ask me whenever it is not clear what a length, AM or PM, a status or a note about a changed time means. Don't guess, and list every row you leave out.

It has to account for every row by its number, counted from the first row below the headings. If it says nothing about row 12, Δt copies nothing and names row 12. Every row it left out is shown to you with its number, its text and the reason, and you confirm those before the calendar opens.

You are also told how many old rows there were and how many bookings they became: "300 rows in your old table: 298 of them became 298 bookings, 2 were left out." Compare the first number with your table, because Δt cannot see a page that your assistant missed. A booking that stands for several old rows is named with their numbers.

## Our own table

Download the empty table on the import page. It is a CSV file with these columns, spelled exactly like this:

| Column | What goes in | |
| --- | --- | --- |
| `start` | `2027-01-05 08:00`, or with an offset such as `2027-01-05T08:00+01:00` | needed |
| `end` | The same. After midnight it is simply the next date | needed |
| `room` | One room, court, chair or person. For a booking of two, make two rows | needed if there is more than one |
| `name` | Who or what it is for | needed |
| `email`, `note`, `people` | `people` is a whole number | if you like |

There are no lengths, no AM or PM and no repeats: a weekly lesson is one row for each date. If any row doesn't fit, nothing is copied, and you see which rows and why. Excel likes to rewrite times, so set the columns `start` and `end` to Text before you type.

Before it copies the table, Δt asks whether everything from your old calendar is in it. If you didn't get to all of it, write down what is missing, one to a line. You see those lines again before you switch over, because those times can be booked here.

## What it works out, and what you check

| | Where it comes from |
| --- | --- |
| Opening hours | Guessed from when your bookings are, because an export doesn't say. With fewer than eight bookings it starts from Monday to Friday, 9 to 5 |
| Length of a new booking | The usual length of your bookings |
| Rooms, courts, tables | The rooms or the calendars in the file. Each becomes a calendar, or a table on the plan of one calendar. One booking of two rooms takes both, also where it stands in the calendar of only one of them. Where the file doesn't show whether two of them can be booked at the same time, Δt asks. If most bookings name no room, one calendar for everything is suggested first |
| How many fit at the same time | One, until you say more. In a class, raise it |
| Time zone | The file. If it names none, your browser's |

Then compare two weeks. Δt lists each room day by day, with the first start, the last end and the number of bookings. Put your old calendar beside it. Above the list is whatever stands out: bookings shorter than 10 minutes or more than four times as long as usual, starts between 23:00 and 06:00, whole days, and a room with far fewer bookings than the others. Δt only shows these. It changes nothing and stops nothing.

In a calendar file, a room that is not one room is asked about: "Courts 1-3" is offered as Court 1, Court 2 and Court 3, "1+2" as Court 1 and Court 2, and for "any" you can say that no room in particular is meant.

A booking that names no room, where the others do, is put into one that is free then. You see each of them and can pick another room. When you switch over, those you left as they were are shown once more.

Whole days that are marked as free are asked about one by one: keep the day closed, or leave it open. Google Calendar marks every whole-day entry as free unless you change it, so your holiday and a birthday look the same in the file. Nothing is copied before you have answered.

What Δt is not sure about is shown to you with its title or row, its time and the reason. Look at those under "not copied": that time can be booked here, so if it is taken, correct it in the old calendar or close it here. To close it, press **Month** on the page of the copied calendar, then the day, then **Close some hours**. With a plan, press the time and the table there, then for example **Close Table 1 at 09:00**. A long list is summed up by reason, room and day, and you can download all of it as a table.

Entries with a time of day that are marked as free are not copied either, so their times can be booked. Cancelled entries are left out. You can look at each of them.

Two bookings at the same time where only one fits: all of that time stays taken, and you see which they are. Entries over whole days close the calendar, as for a holiday, unless you say otherwise.

Repeating bookings are copied for the year ahead, or until an earlier day that you pick, such as the end of your term. You see that day on the import and again when you switch over, where you can pick a later one. After it their times can be booked, so add a newer export before then. If a whole year is more than one account can bring over, Δt says which day is the last that fits.

### Tables and seats on a plan

An export doesn't say where a table stands or how many people it seats. So Δt draws a new plan with one table for each room in the file, all of them in rows. Put them where they really stand and set the seats afterwards, in the plan editor: the bookings stay on their tables. Bookings cannot be brought into a place that already has a plan here. Bring them over as a new one, or enter them by hand.

## Switching over

Only one of the two calendars should take bookings at any time. So the copy stays closed, only you can see its booking page, and nothing opens by itself.

1. Stop your old calendar from taking bookings.
2. Press **Switch over now**. With a link, Δt reads the old calendar once more. With a file, add a newer export, or say that nothing changed.
3. Look at what is different since the copy: new, moved, changed and missing bookings, rooms with a new name, entries that are marked as free, and entries Δt is not sure about, with names and times. For each missing booking, say whether its time is free now or stays taken. A table can't tell Δt that a booking was moved, so there it is one missing and one new, and Δt points out that the name is the same. For a new whole day that is marked as free, say whether it stays closed. The same two weeks are there to compare once more.
4. If entries are not copied, or are marked as free at a time of day, tick that you have looked through them. The calendar doesn't open before that.
5. Say yes, and the calendar opens. If anything changed in the old one while you were looking, even one name or one end time, nothing happens and you see the new differences first.

Bookings for a room that you left out, or whose calendar you deleted here, are among the entries that are not copied, each time you add an export. Before anything opens, Δt compares the old calendar with what is really taken here. If an entry is neither taken nor in the list you saw, it stays closed and tells you which.

Δt never writes to the old calendar, and it forgets the link when it opens. The names and titles of entries that were not copied are deleted then too, and after 30 days if you haven't switched over by then. After that you still see when they are and why they were not copied, and a newer export shows their names again.

Until it opens nobody can find or book the copy: its booking page doesn't exist for anyone but you, it is not in the search, not shown on other sites, and assistants get no times for it.

## The guests of your old calendar

They never hear from Δt: not when their booking is copied, not when it moves, and not when you cancel it. They booked somewhere else, and a message from a site they don't know would only confuse them. So when you cancel a copied booking, tell the guest yourself. Δt reminds you before you press the button. Guests who book here afterwards get their emails as always.

## A newer export later

Add it in the calendar's settings. You see the differences in the same way, bookings already here are recognised, and nothing is there twice. If bookings from before are missing in the new file, their time stays taken unless you free it. If somebody booked here at a time that the old calendar has sold as well, you see both and settle it with one of them.

## Through your agent

| Tool | What it does |
| --- | --- |
| `import_calendar` | Shows what it understood from a `link`, the `text` of an .ics file or the `rows` of a table; with `create` it makes the copy, which stays closed |
| `list_imports` | What you brought over, and when it was last read |
| `switch_import` | Shows what changed in the old calendar since the copy. Called again with the `seen` token of that answer and its number `not_copied_so_can_be_booked_here` as `accept_not_copied`, it opens the calendar, unless the old one changed in between |
| `undo_import` | Takes the copy back while it is not open yet |

Both `import_calendar` and `switch_import` name the whole days that are marked as free, each with an `id`. Your agent asks you about each one and passes your answers as `free_days`: the `id` with `close` or `open`. While one is missing, nothing is copied and nothing opens.

For a table, three things go together:

- `rows`: the bookings with the same columns as [our own table](#our-own-table), each written out, and with `from_rows`: the numbers of the old rows it comes from. A weekly row gives its number to every date.
- `not_copied`: every old row that is left out or unclear, with `row`, `text` and `why`. If a part of it is among the bookings, `partly_copied` says which.
- `rows_in_old_table`: how many rows the old table has. Rows are counted from 1 below the headings, without empty ones. In a timetable, count the filled cells row by row.

Each number from 1 to `rows_in_old_table` has to be in one of the two lists. Otherwise nothing is copied, and the answer names the missing numbers.

From these tools your agent gets the names and titles of entries that are in question: what changed, what is there twice, and what could not be read. The other names it gets only when it asks who booked, with `list_bookings`. It always gets the full number and what each kind is, and pages through a long list with `show`.

## Limits

8 MB for one file, 5,000 bookings still to come for all calendars that one account brings over, and 20 calendars for one account. Prices and the time kept free after a booking are not in an export, so set them afterwards.
