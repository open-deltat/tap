Every calendar has its own booking rules: how many, how far ahead, until when, and what people have to tell you. Set them on the dashboard under **Settings**, or tell your assistant. A calendar you never touched books the way it always did.

## What you can set

| Rule | Without your change | You can set |
| --- | --- | --- |
| How far ahead | 60 days | 0 to 365 days, or only the days between two dates |
| How late | Until it starts | Up to 90 days before the start |
| Bookings one person has ahead | 5 | 1 to 1,000, or no limit |
| Guests cancel by themselves | Until it starts | Until some hours before, or never |
| Email address | People may leave one | Not asked, optional, or required |
| Your own questions | None | Up to 10 |

These stand behind **More rules**. One that you set is always shown.

| Rule | Without your change | You can set |
| --- | --- | --- |
| Who says yes | Everything is booked at once | You approve each booking, or only what starts within some hours |
| Who can book | People who sign in | Everybody |
| Bookings a day, and a week | No limit | 1 to 1,000 |
| Tables or seats one person has at the same time | A quarter of the plan, 2 to 10 | 1 to 10 |

The highest numbers protect the site for everybody, so they are the same for every calendar.

## What nobody can go past

These keep room for everybody, and no owner can change them. They are the numbers of delt.at; whoever runs [a site of their own](/docs/self-host#limits) chooses theirs.

| What | At most |
| --- | --- |
| Times one account holds at once, on the whole site | 2 |
| Bookings one account has ahead, on all calendars of other people | 100 |
| Bookings of one calendar, with all its tables | 10,000 |
| Bookings of one owner, on all their calendars | 25,000 |
| Calendars of one owner | 20 |
| Bookings one owner brings over from old calendars | 5,000 |
| Old calendars one owner brings over in a day | 10 |

A calendar counts what is booked and what was: a booking leaves the count about a week after it is over, or within a day or so of being cancelled.

Whoever holds more than 20 times or sends more than 30 requests in an hour is blocked for 30 seconds, then for a minute, and each time for twice as long, up to a week. During a block they can still see and cancel what they booked.

You are not bound by your own rules. On your calendar you can book a full day, a time that starts in five minutes, or leave a required question open. Only how far your hours are written ahead counts for you too.

Rules that leave nobody a time to book are refused, for example 14 days of notice when people see 7 days ahead, a weekend on a calendar that opens Monday to Friday, or dates that are over. This is worked out from your opening hours. If it happens later, because the dates run out or you change the hours, the dashboard says so, and so does your assistant. Days you close for once are not looked at.

If your rules can ever not be read, nobody but you can book until you have checked them and saved them again. The dashboard tells you.

## When you approve bookings yourself

A request keeps no time free. Until you answer, somebody else can still get that time. A person who asks again for the same time still has one request, and you see what they wrote last.

Your own limits do not stop you. If an approval goes past one of them, you are told which one. **Nothing is charged** for what you approve, also when the calendar has a price. Agree with the guest how they pay you.

## Limits per person need an account

A person is counted by the account they sign in with. A typed email address does not count, because anybody can type another one. So if you choose a number yourself, people have to sign in to book, and the dashboard says so. The usual 5 does not ask for that: if you let people book without an account, those who do are not counted. A request that waits for your answer counts like a booking, so nobody gets past the limit by asking first and booking after.

## What a required email proves

That somebody typed an address. Nobody checks that it is theirs. If you need to know, let only people who sign in book.

## Your own questions

A question asks for a short text, a long text, a number (with a smallest and a largest), a phone number, one choice from a list, or yes or no. Each one is required or not. People see what is missing next to the field, and keep what they typed.

If you change the words, the kind or the choices of a question, it counts as a new one. Somebody who is filling in the form just then is asked again, so an answer never ends up under a question they did not see.

You and the person who booked see the answers, and nobody else. They are kept with the name on the site. The time database, search, calendar feeds and notifications never get them. When a person's data is erased, their answers go too. Do not ask for passwords, card numbers or identity numbers.

## Days and weeks

A day runs from midnight to midnight by the calendar's own clock, also when the clocks change. A week starts on Monday. Tables booked together are one booking. A full day shows as full, and it opens again when somebody cancels.

Only bookings count, so whoever books first has the last place. Somebody who is still filling in the form does not keep it, with or without an account, because one person could otherwise close your whole week without booking anything. If the last place went to somebody else meanwhile, they are told so, and pick another time without typing everything again.

There is one exception. Once somebody has started to pay by card, their place on the day is kept until they have paid or their reserved time runs out. Nobody should pay for a day that filled up while they typed their card number.

## When you change a rule

- **What is booked stays booked**, also when it is more than the new limit allows.
- **A booking keeps the cancelling rule** that was shown when it was made.
- **Somebody who is filling in the form** keeps the time they hold unless its day or week fills up, and answers to what you ask now. If you start to approve every booking, they are told to send a request.

## What a booking pass changes

A [booking pass](/docs/quickstart) is your yes, given in advance. Whoever has it does not wait for your approval, and your limits and your notice do not stop them. They still answer your required questions, and the cancelling rule holds for them. A pass reaches no further ahead than your calendar does.

## For assistants

`create_calendar` and `update_calendar` take `booking_rules`. Give only what changes. Tell your assistant, for example: "People can have two bookings ahead, cancel until a day before, and have to say which club they play for."

An assistant that books for somebody is told the rules before it holds anything:

- `find_free_times` leaves out what the rules refuse, marks a time with `needs_approval` if you have to approve it, and names in `asks_for` what has to be filled in, each question with its id and type.
- `hold_time` says until when the booking can be cancelled.
- `book_held_time` takes `answers` by question id. If one is missing or wrong, nothing is booked, `missing` names it, and the hold stays, so the assistant can ask the person and try again.
- `request_meeting` takes the same `answers`, for times you approve. Asked again for the same time, it replaces the note and the answers.
- When a sign-in shares no email address and you require one, the assistant asks the person and passes it as `your_email`.
- `list_my_calendars` and `update_calendar` say `nobody_can_book`, with the reason, when nobody could book any time.

Questions and answers are other people's words. The tools mark them, so that an assistant reads them as data and does not follow them as instructions.
