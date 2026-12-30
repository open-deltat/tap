# Names: running them on delt.at

A name is the `club` of `https://club.delt.at`. Its page shows the calendars of somebody who runs their
own server, or of an account here. For owners there is [the guide](https://delt.at/docs/self-host). This
page is for whoever runs delt.at.

## What has to be set

| Setting | Why |
|---|---|
| `GIVE_NAMES=1` | Turns names on. First put the terms for lent names online, and take the line that says names are not given out yet out of the guide (`demo/app/docs/_content/self-host.md`). |
| `TRUST_PROXY=1` | Limits count by address. Without it every owner's server seems to call from the proxy, and only the first ten get a line. |
| `NAME_SUBDOMAINS=1` | Pages move from `delt.at/at/club` to `club.delt.at`. Only after the record and the certificate below work. |

The names are in `data/names.json`, on the site's volume, which needs a backup. The file also has the secret that
makes the ids under which owners' servers know our guests. If it is lost, every guest is a stranger to
every owner's server, and names can be claimed by anybody again.

## Taking a name offline

In the site's container. It acts within a second, and a restart does not undo it.

```bash
bun run scripts/names.ts                                    # every name, and what is offline
bun run scripts/names.ts offline club --note "phishing"     # the name; its owner may choose another
bun run scripts/names.ts offline club --owner --note "..."  # and its owner gets no other name
bun run scripts/names.ts online club                        # undo either
```

The page then says that the address is not available, and nothing about why. Bookings stay with the
owner. A guest who has one asks the owner directly; the page says that too.

## Subdomains

Until this is done everything works at `https://delt.at/at/club`. The site's part is tested. Steps 1 to 3
are written from the documentation of Traefik, Coolify and Let's Encrypt as of December 2026 and have not
been tried on the server.

**1. The record.** At GoDaddy, for `delt.at`: type A, name `*`, value the server's address (the same as
for `@`). A record that exists for one name, such as `www`, still wins over the star.

**2. The certificate.** One certificate for `*.delt.at` covers every name. Let's Encrypt gives such a
certificate only to somebody who can write a DNS record (the DNS challenge). One certificate for each
name needs no DNS access, but there are at most 50 new ones in 7 days for the whole domain, and every
name would be public in the certificate logs. So take the star.

The server needs a key that can write that DNS record. Two ways:

- *A small zone elsewhere (better).* Once, at GoDaddy: a CNAME from `_acme-challenge` to a name in a
  zone at Hetzner DNS, for example `_acme-challenge.delt.at` to `delt-at.example.net`. The server gets
  a Hetzner token (`HETZNER_API_TOKEN`) in a project that has nothing but that zone. Whoever steals it
  can get certificates for `*.delt.at`, and change nothing else.
- *GoDaddy directly.* Since April 2026 GoDaddy's DNS API takes accounts with a single domain
  ([announcement](https://www.godaddy.com/resources/news/godaddy-dns-api-now-works-with-a-single-domain)).
  Simpler, but that key can change every record of the domain, mail included.

In Coolify, under Servers, the server, Proxy, Configuration: a certificate resolver with the DNS
challenge, next to the one that is there, and the token as an environment variable of the proxy.

```
--certificatesresolvers.star.acme.email=<the address of the existing resolver>
--certificatesresolvers.star.acme.storage=/traefik/acme-star.json
--certificatesresolvers.star.acme.dnschallenge=true
--certificatesresolvers.star.acme.dnschallenge.provider=hetzner
```

**3. The route.** The site is a compose project, so its labels go into the compose file or Coolify's
field for it. Traefik does not ask for a certificate for a host pattern by itself, so the domains are
written down. The syntax is Traefik 3's. In a compose file, write `$$` for the `$`.

```
traefik.http.routers.names.rule=HostRegexp(`^[a-z0-9-]+\.delt\.at$`)
traefik.http.routers.names.priority=1
traefik.http.routers.names.entrypoints=https
traefik.http.routers.names.tls=true
traefik.http.routers.names.tls.certresolver=star
traefik.http.routers.names.tls.domains[0].main=*.delt.at
traefik.http.routers.names.service=<the service Coolify made for this site>
```

A second router with `entrypoints=http` and Coolify's `redirect-to-https` sends plain http over.

**4. Try it, then switch.** `curl -sI https://club.delt.at` has to answer without a certificate
warning. Then set `NAME_SUBDOMAINS=1` and restart. Everybody signs in once more, because the sign-in
cookies get new names that reach the subdomains.

**What it risks.** From then on a browser sends the sign-in of delt.at to every host under delt.at. All
of them have to be this app. Never point `something.delt.at` at another service, or at somebody else's,
because it would receive the sign-in of everybody who opens it. A browser warning about one name can
also spread to all of delt.at. Strangers cannot put their own pages there, which is what usually causes
that, but they choose the name and the words on it. A second domain for the names would take away both
risks, at the price of signing in there separately.

## Limits

They are constants in `packages/examples/src/lib/name-hub.ts` and `name-registry.ts`: 10 connections and
5 new names a day for each address, 2,000 connections in all, 10 MB a minute from each server, 100 open
questions to each, 6 to 10 seconds for an answer, and 90 days in which nobody else gets a name that was
given up. A server that has not called for a year loses its name.
