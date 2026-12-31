At the end of this page you have your own booking site at your own address: people sign in, find a free time and book it, and you or your assistant set up the calendars. It runs on a computer of yours. You need no account with us or with anybody else.

You need about half an hour, and a shell on the computer it should run on. Only want the Δt database for your own code? That is [Δt on its own](/docs/sdk/self-host).

## Try it on your own computer first

You need [Docker](https://docs.docker.com/get-started/get-docker/) and Git.

```bash
git clone https://github.com/open-deltat/tap
cd tap/self-host
./setup.sh --address http://localhost:3000 --name "Trying it" --email you@example.org
```

The first start builds the site and takes a few minutes. Then `setup.sh` prints a link. Open it, choose a password, and you are the owner.

Calendars are made by telling an assistant; the website has no form for it. Here it has to be an assistant that runs on this same computer, such as Claude Code: the dashboard has the line that connects it. One in the cloud cannot reach `localhost`, and that includes claude.ai and the connectors of Claude Desktop. Sign in when it asks, and tell it which calendar you want. Then open the booking page in another browser, make an account there, and book a time.

**On a rented server**, `localhost` is that server and not the computer in front of you. Run this on your own computer and leave it open while you try things: `ssh -L 3000:localhost:3000 you@your-server`. Then `http://localhost:3000` opens the site.

Done trying? This removes the site and everything in it: `docker compose down`, then delete the `tap` folder (on Linux with `sudo`, because Docker owns the data files).

## Take bookings without a domain

**delt.at does not give out names yet.** Until it does, use a domain of your own, as described under "Put it on a server". What follows is how it will work.

Your site can have a short name at delt.at, such as `club`. People then book at `https://club.delt.at`, and your computer needs no domain, no certificate and no open port. It can stand at home.

```bash
./setup.sh --address https://club.delt.at --name "Tennis Club" --email you@example.org
```

A site you already have gets a name, or another one, with `./name.sh club`. The command prints the address people open. While short addresses are being set up that is `https://delt.at/at/club`.

**The name is lent to you, not yours.** We can take it back, and at once if it is used to harm people. If you need an address that is yours, use a domain of your own, as described below.

How it works:

- **Your server calls us** and stays on the line. We show the booking page and ask your server what is free. Holds and bookings are made and kept on your server only; we keep no copy.
- **When your computer is off**, or has no internet, the page says that you cannot be reached, and nobody can book. It connects again by itself.
- **Guests sign in at delt.at.** Your server learns the name they type, their email if they type one, and an id that we make for your server alone. The limits of your calendars apply to them as to everybody else.
- **You open your own site** at `http://localhost:3000` on that computer. From another one: `ssh -L 3000:localhost:3000 you@your-server`, then the same address.
- **The page lists the calendars you put in search**, and any other you choose under its settings. The rest open for whoever has their link, which the dashboard shows.

What does not work through a name: calendars that take payment by card, and calendars where you confirm each request. The page tells guests to ask you directly. Guests get no email from it either.

**Changing the name.** `./name.sh other-name` takes the new one first. Only when that worked is the old one given up: it stops working at once and leads nowhere. Nobody else gets it for 90 days, and in that time you can take it back. You can leave three names behind in 90 days. A server that has not called us for a year loses its name.

**Your bookings are not touched** when a name changes or goes offline. They stay on your server, and you see and cancel them there. But a guest can no longer look at or cancel theirs at the old address. They have to ask you, so tell those who have a booking.

The name belongs to a key in `data/site/listing-key.json`, which is in every backup. Without it nobody, not even you, can use the name again before the year is over. Run the site in one place only: a second copy with the same key is turned away while the first is connected.

## Put it on a server

1. **A server.** Any Linux computer that is always on, with at least 2 GB of memory. Building the site needs that much, running it far less; with 1 GB the build is cut off. About 5 GB of the disk is in use after the setup, and updates and backups add to it. Install Git and [Docker Engine](https://docs.docker.com/engine/install/), which brings `docker compose`. One computer runs one site.
2. **A name.** With whoever sells you your domain, point a name such as `book.example.org` at the server's IPv4 address (an A record). Make no AAAA record, for IPv6: Docker would show the site one and the same address for everybody who comes that way, and somebody who guesses passwords would lock all of them out. Choose it well: it is part of every account, and "Changing the address" below says what a change takes.
3. **Open ports 80 and 443** in the server's firewall. Port 3000 stays closed; the site only answers there to the server itself.
4. **Run the setup** on the server:

```bash
git clone https://github.com/open-deltat/tap
cd tap/self-host
./setup.sh
```

It asks for the address (`https://book.example.org`), the site's name and your email. It makes the passwords and keys itself and keeps them in the file `.env`, which only you should be able to read. The certificate for https comes from Let's Encrypt by itself; by running the setup you use their service under [their terms](https://letsencrypt.org/repository/).

If the browser warns about the certificate, the name does not point at the server yet, or port 80 is closed. `docker compose logs https` says which.

**You already have a web server that does https?** Add `--own-https`, and pass requests on to `127.0.0.1:3000`, WebSockets included. It must replace the `X-Forwarded-For` header with the visitor's address, and not add to one the visitor sent. The limits on password guessing count by that address.

## Set up your calendars

You make them by telling an assistant. Any assistant that speaks MCP can do it, in the cloud too: add `https://book.example.org/mcp` as a connector, sign in, and say what you have. "Two tennis courts, open every day from 8 to 22, one hour each, 24 euros" is enough. The dashboard then shows your calendars, and there you change their hours and see who booked.

How many times one person can book, how far ahead, until when they can cancel and what they have to tell you: that is up to you, for each calendar. See [booking rules](/docs/booking-rules).

Only owners make calendars. Everybody else who makes an account can book. For a second owner, or for somebody who forgot their password, make a link and send it to them yourself, because the site does not email such links:

```bash
docker compose exec site bun run scripts/welcome-link.ts ada@example.org --owner
```

Leave out `--owner` for a guest. The link works once, for a day. Whoever has it is that person.

A new password signs that person out everywhere and disconnects their assistants, so this is also what to do when somebody else got into an account. If a guest becomes an owner, they get a new, empty account: the site cannot know who made the old one, and what was booked with it no longer shows under "Your bookings". The bookings themselves stay.

**Your limits.** Your site starts with the limits of delt.at, so that no single person or calendar takes everything. They are yours to change: see [limits](#limits).

**Your legal notice.** In many countries a site needs one, and one about privacy: you now keep people's names and emails. Put its address in `.env` as `LEGAL_NOTICE_URL` and run `docker compose up -d`. It is then linked on every page.

**Emails about bookings.** Give the site a mail server and it writes to guests who leave an address, and to you when somebody books or cancels. Put the server in `.env` as `MAIL_URL`, in this form, with special characters in the password percent-encoded, and run `docker compose up -d`:

```
MAIL_URL=smtps://user:password@smtp.example.org:465?from=bookings@example.org
```

The site never checks whether an address belongs to the person who typed it. So a guest's email has the day, the time and a link to your booking page, but no names, and at most 50 confirmations go out in a day. After that people can still book, the booking page tells them that no email will come, and you see it on your dashboard. How often you hear from it is a setting on the dashboard.

**Money.** A price is shown to whoever books. The site does not collect it yet; people pay you as they do today.

## Limits

Put any of these in `.env` and run `docker compose up -d`. A count takes a whole number, or `none` for no limit. What cannot be read is ignored, and the log says so.

| Setting | What it limits | Without it |
| --- | --- | --- |
| `LIMIT_BOOKINGS_PER_PERSON` | Bookings one person has ahead on one calendar, where its owner chose nothing | 5 |
| `LIMIT_BOOKINGS_PER_ACCOUNT` | The same on all calendars of other people together | 100 |
| `LIMIT_OPEN_HOLDS` | Times one account holds at once | 2 |
| `LIMIT_HOLDS_PER_HOUR` | Times one account, or one address without an account, holds in an hour | 20 |
| `LIMIT_HOLDS_PER_HOUR_ADDRESS` | The same for all accounts at one address | 40 |
| `LIMIT_HOLDS_PER_HOUR_VISITORS` | The same for everybody without an account together | 600 |
| `LIMIT_REQUESTS_PER_CALENDAR` | Requests of one person that wait for an answer on one calendar | 3 |
| `LIMIT_REQUESTS_PER_PERSON` | The same on all calendars together | 10 |
| `LIMIT_RULE_COUNT` | The highest number an owner can set for bookings per person, day or week | 1000 |
| `LIMIT_TOGETHER` | Tables or seats in one booking, up to 100 | 10 |
| `LIMIT_DAYS_AHEAD` | How many days ahead a calendar can be booked, up to 3650 | 365 |
| `LIMIT_NOTICE_DAYS` | The longest notice an owner can ask for, in days, up to 3650 | 90 |
| `LIMIT_SLOT_MINUTES` | How long one booking can be, in minutes with commas between them. A new calendar starts at 30 | 5,10,15,20,30,45,60,90,120,150,180 |
| `LIMIT_CALENDARS_PER_OWNER` | Calendars of one owner | 20 |
| `LIMIT_CALENDARS` | Calendars on the whole site | 5000 |
| `LIMIT_RECORDS_PER_CALENDAR` | Bookings of one calendar with its tables, until about a week after they are over | 10000 |
| `LIMIT_RECORDS_PER_OWNER` | The same for all calendars of one owner | 25000 |
| `LIMIT_RECORDS` | The same for the whole site | 100000 |
| `LIMIT_IMPORTED_BOOKINGS` | Bookings one owner brings over from old calendars | 5000 |
| `LIMIT_IMPORTS_PER_DAY` | Old calendars one owner brings over in a day | 10 |
| `LIMIT_REQUESTS_PER_HOUR` | Requests one account sends in an hour | 30 |
| `LIMIT_BLOCK_FIRST_SECONDS` | How long the first block is, in seconds; `none` for no blocks | 30 |
| `LIMIT_BLOCK_LONGEST_HOURS` | The longest block that comes by itself, in hours, up to 8760 | 168 |
| `LIMIT_BLOCK_QUIET_HOURS` | Hours without a block after which the next one is short again, up to 8760 | 168 |
| `LIMIT_BLOCK_ADDRESS_HOURS` | Both of these for an internet address, up to 24 | 1 |

`LIMIT_RECORDS` is about memory. Once a day the site reads all of them to delete the old ones: with 300,000 that takes about 1 GB and a second on a fast computer, in which nobody gets an answer. Imports fill at most half of it.

A calendar with other lengths than the usual ones cannot be found from other sites, and does not show under a name at delt.at.

### Blocks

Whoever goes past the holds or the requests for an hour is blocked for 30 seconds. Each time it happens again, the block is twice as long: a minute, two, four, up to a week. Asking again during a block does not make it longer. A blocked person cannot hold, book, ask for a time or set up a calendar. They still see and cancel what they booked, and they read until when it lasts.

People without an account are blocked by their internet address, for an hour at most, because an office can share one. That needs `TRUST_PROXY=1`, which the setup sets when your site has an address of its own. The address is deleted within about ten minutes once an hour has passed since the block ended. Your notice about privacy should say so.

You can also block an account yourself:

```bash
docker compose exec site bun run scripts/blocks.ts                       # who is blocked now
docker compose exec site bun run scripts/blocks.ts who ada@example.org   # the accounts that used this email
docker compose exec site bun run scripts/blocks.ts block ACCOUNT --days 7
docker compose exec site bun run scripts/blocks.ts unblock ACCOUNT
```

Leave out `--days` to block until you lift it. Put the account in quotes, because it has a `#` in it.

## Backups

```bash
./backup.sh
```

This writes everything into one file in `backups`: calendars, bookings, accounts, settings and keys. The site stands still for a second or two, and the script ends when it answers again. Whoever has the file has all of that, so guard it, and keep a copy on another computer. A backup on the same disk is lost with the disk.

Every night at three, with `crontab -e` and your own path:

```
0 3 * * * cd /home/you/tap/self-host && ./backup.sh
```

Old backups are not deleted for you.

Do not copy `data` yourself while the site runs. The accounts and the names are in a database, `data/site/tap.sqlite`, with its newest changes in a second file beside it. Copied while they change, the two may not fit together. `backup.sh` pauses the site first.

To put one back:

```bash
./restore.sh backups/2027-01-31-030000.tar.gz
```

What was there is moved aside, not deleted. On a new server: clone, copy the backup file over, point the name at the new server and run the same command. Do it once before you need it, on another computer.

## Updates

```bash
./update.sh
```

It makes a backup, fetches the newest version, builds and starts it. If the new one does not start, it prints the command that brings back the old one with its data.

## Going back to an older version

`restore.sh` with the backup from before the update brings back everything as it was then. Bookings made since are not in it.

To keep them, go back without the backup. Versions before January 2027 kept names and accounts in JSON files, and do not start on a database: they say that a file cannot be read. So write the files first:

```bash
docker compose stop site
docker compose run --rm site bun run scripts/back-to-files.ts
git checkout <the older version>
docker compose up -d --build --wait
```

The database is put aside in `data/site`, in a folder that starts with `sqlite-until`. When you update again later, the files are moved into a new database.

The move to the database leaves the old files in `data/site/before-sqlite`. They have the names and emails of that day in them, also of people who asked you later to delete theirs. Once the site has run well for a week or two, delete that folder, and any that starts with `sqlite-until`.

## When something is wrong

- **What does it say?** `docker compose logs --tail 50 site`, and the same with `deltat` or `https`.
- **Nobody can open your delt.at address.** The dashboard says whether the site is connected, and why not. So does `docker compose logs site | grep name:`.
- **The disk is full.** The pages still open, and new bookings and accounts are refused. Nothing that was confirmed is lost. Make room (`docker system prune` removes old builds, and look in `backups`), and it goes on by itself.
- **It does not start and names a file it cannot read.** It stops on purpose, because starting would overwrite that file with an empty one. Restore a backup. If you have just gone back to an older version, see [above](#going-back-to-an-older-version).
- **It does not start and says that something in `NETWORK_SERVERS` is not an address.** Correct it in `.env`, then `docker compose up -d`.
- **Everybody has to sign in again.** `SESSION_SECRET` in `.env` changed.

## Changing the address

Change `PUBLIC_BASE_URL` and `SITE_DOMAIN` in `.env`, and add the old address, or nobody finds their calendars and bookings any more:

```
AUTH_TRUSTED_ISSUERS=https://old.example.org
```

Then `docker compose up -d`. Keep that line for good, and after another change list every old address, with commas between them. Assistants have to be connected again, at the new address.

## Another way to sign in

People have an email and a password here, kept on your server. To use your own Keycloak, Authentik, Entra or another OpenID Connect provider, set `AUTH_ISSUER` and `AUTH_CLIENT_ID` in `.env`. Everybody signed in there can then make calendars.

## Be found from other sites

Your places can show up in searches on other servers, and other people's in yours: [the network](/docs/network).
