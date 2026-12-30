Every calendar has its own booking rules: how many, how far ahead, until when, and what people have to tell you. Set them on the dashboard under **Settings**, or tell your assistant. A calendar you never touched books the way it always did.

## What you can set

| Rule | Without your change | You can set |
| --- | --- | --- |
| Who says yes | Everything is booked at once | You approve each booking, or only what starts within some hours |
| How far ahead | 60 days | 0 to 365 days, or only the days between two dates |
| How late | Until it starts | Up to 90 days before the start |
| Email address | People may leave one | Not asked, optional, or required |
| Your own questions | None | Up to 10 |
| Bookings one person has ahead | No limit | 1 to 1,000 |
| Bookings a day, and a week | No limit | 1 to 1,000 |
| Tables or seats one person has at the same time | A quarter of the plan, 2 to 10 | 1 to 10 |
| Times one person can reserve while they fill in the form | 2 | 1 or 2 |
| Guests cancel by themselves | Until it starts | Until some hours before, or never |

The highest numbers protect the site for everybody, so they are the same for every calendar. One of them reaches across calendars: nobody holds more than two times at once on the whole site.

You are not bound by your own rules. On your calendar you can book a full day, a time that starts in five minutes, or leave a required question open. Only how far your hours are written ahead counts for you too.

## Limits per person need an account

A person is counted by the account they sign in with. A typed email address does not count, because anybody can type another one. So if you limit how many bookings one person has ahead, people have to sign in to book, and the dashboard says so. The limit on reserved times does not reach people who book without an account.

## What a required email proves

That somebody typed an address. Nobody checks that it is theirs. If you need to know, let only people who sign in book.

## Your own questions

A question asks for a short text, a long text, a number (with a smallest and a largest), a phone number, one choice from a list, or yes or no. Each one is required or not. People see what is missing next to the field, and keep what they typed.

You and the person who booked see the answers, and nobody else. They are kept with the name on the site. The time database, search, calendar feeds and notifications never get them. When a person's data is erased, their answers go too. Do not ask for passwords, card numbers or identity numbers.

## Days and weeks

A day runs from midnight to midnight by the calendar's own clock, also when the clocks change. A week starts on Monday. Tables booked together are one booking. A full day shows as full, and it opens again when somebody cancels.

## When you change a rule

- **What is booked stays booked**, also when it is more than the new limit allows.
- **A booking keeps the cancelling rule** that was shown when it was made.
- **Somebody who is filling in the form** keeps the time they hold, but answers to what you ask now. If you start to approve every booking, they are told to send a request.

## What a booking pass changes

A [booking pass](/docs/quickstart) is your yes, given in advance. Whoever has it does not wait for your approval, and your limits and your notice do not stop them. They still answer your required questions, and the cancelling rule holds for them. A pass reaches no further ahead than your calendar does.

## For assistants

`create_calendar` and `update_calendar` take `booking_rules`. Give only what changes. Tell your assistant, for example: "People can have two bookings ahead, cancel until a day before, and have to say which club they play for."

An assistant that books for somebody is told the rules before it holds anything:

- `find_free_times` leaves out what the rules refuse, marks a time with `needs_approval` if you have to approve it, and names in `asks_for` what has to be filled in, each question with its id and type.
- `hold_time` says until when the booking can be cancelled.
- `book_held_time` takes `answers` by question id. If one is missing or wrong, nothing is booked, `missing` names it, and the hold stays, so the assistant can ask the person and try again.
- `request_meeting` takes the same `answers`, for times you approve.

Questions and answers are other people's words. The tools mark them, so that an assistant reads them as data and does not follow them as instructions.
