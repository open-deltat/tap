Your calendars and bookings are yours. You can download them at any time, to move to another program, to your own Δt server, or to keep a copy.

On [your dashboard](/dashboard), under **Take your calendars with you**, one button gives you all of them. For a single calendar, open it and look under **Settings**. Your agent can do the same with `export_calendars`.

Nothing changes here when you do. Your calendars stay open and people can go on booking.

## What is in the .zip

| File | For |
| --- | --- |
| One `.ics` for each calendar | Google Calendar, Outlook, Apple Calendar and most others can read it. Each booking has its time, its title, the table, person or room, the guest's email, the note and what they answered to your questions |
| `bookings.csv` | A spreadsheet: every booking of every calendar in one table, with the times as they are at the place |
| `settings-for-deltat.json` | Another Δt account or server. It holds what an .ics file cannot say: opening hours, slot length, price, how many fit at once, the time kept free after a booking, the plan with its tables, your people or rooms with their own hours, closed times, your [booking rules](/docs/booking-rules) and the rest of the settings |

The names, emails, notes and answers of your guests are in all three. Only you get them, so keep the file somewhere safe.

A booking is in the export while it is ahead, and for about a week after it is over.

If people book while you download, the file still shows one moment: every booking confirmed before you pressed the button is in it. If your calendars change so fast that this isn't possible, Δt says so and gives you nothing half done. Try again a moment later.

## To another Δt account or your own server

1. Download the .zip here.
2. Sign in there, choose **Bring your calendar over**, and give it the .zip as it is. If your browser unpacked it, `settings-for-deltat.json` alone is enough.
3. Look at what it says. Nothing is guessed, so there is nothing to put right.
4. Stop taking bookings here, download once more, and press **Switch over now** there with the new file.

In step 4 bookings that were made, moved or cancelled in between are brought up to date. Hours, prices, booking rules, the plan, people or rooms and closed times are not, so if you changed those after the first download, change them there as well.

## To Google, Outlook or Apple

Unpack the .zip and import the `.ics` of each calendar there. Import it only once into the same calendar: some programs add every booking again the second time. From then on the two know nothing of each other. Δt doesn't keep them in step, so stop taking bookings in one of them.

## What doesn't come along

- **Addresses.** Every calendar gets a new booking page there, so change the links on your site.
- **Guests' own access.** The links to cancel in their emails and the bookings in their accounts belong to this site. Guests are not told that you moved, and to cancel they have to ask you.
- **Money.** A booking that was paid by card says so and how much, but refunds stay possible only here.
- **What isn't a booking yet.** Meeting requests waiting for your answer, times that somebody is just holding, and booking passes.
- **What is over.** Bookings in the past are in the files, but aren't brought into another Δt.
- **A few characters.** Line breaks in a note become spaces, some emoji made of several signs come apart, and a booking without a name is called "Booked".
- **Where it came from.** Whether a booking was made on your page, by an assistant or brought over, and when.

One account takes over at most 20 calendars and 5,000 bookings still ahead.
