# Where the time goes

A dashboard on your own computer that shows how long each round trip from TAP to Δt takes, how much
of it Δt needs itself, how many round trips a page makes, and each step of the slowest requests.
It needs Docker. Nothing here is part of a deploy.

```bash
bun run observe        # starts it: http://localhost:3070
cd demo && bun run build && cd ..
DELTAT_BIN=/path/to/deltat bun run observe:load        # 60 seconds, 8 guests at once
DELTAT_BIN=/path/to/deltat bun run observe:load 30 1 --keep   # 30 seconds, one guest, then stays open
bun run observe:stop   # stops it and forgets the numbers
```

`observe:load` starts a Δt and a site of its own, fills them with calendars, lets guests search, open
pages, hold and book, and throws everything away. For your own Δt and site, start Δt with
`DELTAT_METRICS_PORT=5672` and the site with `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318`.

## Read it

- **One guest first, then many.** With one guest you see what a request costs. With many you see what
  waits for what: the site runs its code on one thread, so while it computes, answers from Δt lie there.
- **Inside Δt / outside Δt:** outside is the network, the driver, waiting for a free connection, and
  the site being busy when the answer comes.
- **Many round trips on one page** usually mean a loop that reads one thing at a time.
- **A write waits for the disk.** Δt answers after the flush, so a write takes at least one.

## How it works

Nothing is sent or loaded unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set (`demo/instrumentation.ts`).
Then `demo/lib/observe.ts` makes one trace per request out of three things that are there anyway:
Next's own spans, what the Postgres driver publishes about every statement, and the name of each MCP
tool called. A statement outside a request, like a change that comes in over `/ws`, is a trace of its own.

A trace holds no ids, names, addresses, messages or values: `withoutPrivate` lets through a short list
of attributes and drops the rest. Something new you want to see has to be added to that list, and must
never be something a guest typed or could be found by.

`collector.yaml` reads Δt's metrics and gives its commands TAP's names. A new command in Δt needs a
line there, or it is missing from the "Inside Δt" column. The rest is the image `grafana/otel-lgtm`.
To change the dashboard, edit it in Grafana and paste its JSON over `dashboard.json`.
