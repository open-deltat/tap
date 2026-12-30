Every server keeps its own calendars, accounts and bookings. The network is only this: servers publish what is free, and searches read it. Somebody looking for a court on one site finds yours, follows the link, and books on your server under your rules. Nobody in the middle can book, change or hold anything.

## Be found on other sites

1. **List the calendar in search** and give your place's website, on the dashboard or through your assistant. Without a website it stays on your own site.
2. **Link to your booking page from that website's front page.** One ordinary link to one of your calendars, for example `https://book.example.org/b/01J…`, is enough for all of yours. On [your own server](/docs/self-host), where only owners set up calendars, a link to its front page works too. On a server where anybody can set one up, such as delt.at, the link has to go to a calendar.
3. **Ask whoever runs a search to read your server.** They add its address to their list.

Everything you list becomes public: name, place, price and free times for the next 14 days. Your bookings and your account do not.

## Show other people's places

Put their servers' addresses in `.env` and run `docker compose up -d`:

```
NETWORK_SERVERS=https://book.example.org,https://courts.example.com
```

Your search reads them every five minutes and shows their places beside yours, nearest first, at most ten from one server and five from one owner. Each one says which website links to it and on which server it is booked. An assistant searching your site gets the same, with the address to connect to for booking there.

`https://your-site/api/copies` shows which servers were read, how many places are shown, and which were left out: `no link` means that their website does not link to them, `not checked yet` that it is still waiting its turn. Twenty websites per server are looked at in each round.

You decide whom to read. Nobody gets on your list by signing up, and nothing is read from a server that is not on it.

## Is it really that club?

A signature proves which server wrote a listing. It does not prove that the club exists, and anybody can type a club's name. So a place is shown only while the front page of its website links to it. An invented owner cannot put a link on the real club's website, and links marked as comments or advertising do not count.

This is what it does not catch: somebody can register `tennis-club-cologne.example`, put up a page and link to themselves. The website's address is therefore written on every result. If you do not know it, look at the website before you pay anybody.

The check looks at the page as the server sends it. A website that writes its links only with JavaScript has to carry this one in the page itself.

## What a copy is worth

A copy is a few minutes old and good for an hour. The owner's server decides: a time that is gone is refused there, and so is one that the owner's [booking rules](/docs/booking-rules) do not allow. What they already rule out is not published: full days, and times that are too far ahead or too soon. If the price differs from the one the search showed, the booking page says so before you book. An assistant passes the price the person agreed to, when it holds the time and again when it books, and is refused if the real one is higher.

A server that is slow, down or sends nonsense costs a search nothing, because searches only look at copies. When a server stops answering, its places disappear within the hour.

## For people who write their own

`GET /.well-known/tap.json` answers with `format`, `address`, `name`, `keys` (its public keys), `listings`, `assistants` (whether assistants can sign in and book at `<address>/mcp`) and `operatorsOnly` (whether only the people who run the server set up calendars on it). Say `true` there only if it is so: it lets a link to your front page speak for every calendar you have. Each listing is signed by itself (JWS compact, EdDSA), so a copy can be passed on and still be checked. `GET /api/copies?server=<address>` gives a search's copies unchanged.

A listing carries: `address`, `id`, `name`, `place`, `kind`, `lat`, `lon`, `timezone`, `slotMinutes`, `priceCents`, `pricesDiffer`, `currency`, `takesRequests`, `website`, `owner`, `signedAt`, `expires` and `free`, a list of `[start, end, people]` for the next 14 days. `start` and `end` are in milliseconds. `people` is the largest party there is room for then, at one table or at several that are booked together, and `null` where nobody picks a table or seat. What lies beyond that is cut off when it is read, and a listing with more than 1,500 slots is refused. Book at `<address>/b/<id>`, or over MCP at `<address>/mcp` with `hold_time` and `book_held_time`.

When you read other people's servers, take https on public addresses only, check that again after every redirect, and cap size, time and every number that decides how much work you do. The reason for the first: an address somebody else wrote can point into your own network.
