import { AsyncLocalStorage } from "node:async_hooks";
import { tracingChannel } from "node:diagnostics_channel";
import { context, propagation, SpanKind, SpanStatusCode, trace, type Context, type Span as ApiSpan } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, TracerProvider, type ReadableSpan, type SpanExporter, type SpanProcessor } from "@opentelemetry/sdk-trace";

// One trace per request, from the page or tool call down to each round trip to Δt. Next makes the
// spans of a page itself, the Postgres driver publishes every statement it sends, and the MCP server
// every tool call (meetings-mcp.ts); this only turns the last two into spans and sends them all off.
// Loaded by instrumentation.ts, and only when somebody measures. How to: observe/README.md.

const VERBS = new Set(["SELECT", "INSERT", "UPDATE", "DELETE", "LISTEN", "UNLISTEN"]);
const TABLES = new Set(["resources", "rules", "holds", "bookings", "availability"]);

/** "SELECT availability". Made of the words above only, so nothing a statement carries can get into a name. */
export function statementName(text: string | null): string {
  const words = text?.split(" ") ?? [];
  const verb = words[0] ?? "";
  if (!VERBS.has(verb)) return "other";
  const table = words.find((word) => TABLES.has(word));
  return table ? `${verb} ${table}` : verb;
}

const KEPT = ["http.method", "http.route", "http.status_code", "next.route", "next.span_type", "db.system.name", "error.type", "tap.tool", "tap.waited_ms", "tap.round_trips"];

/**
 * The span with nothing in it that could name a person, a booking or a key. Next also reports full
 * addresses, which hold booking ids, manage keys and what people searched for, and errors with their
 * message, which can quote anything. So only what is on the list above leaves the site.
 */
export function withoutPrivate(span: ReadableSpan): ReadableSpan {
  return Object.create(span, {
    // The one kind of span Next names after an address.
    name: { value: span.attributes["next.span_type"] === "AppRender.fetch" ? "fetch" : span.name },
    attributes: { value: Object.fromEntries(Object.entries(span.attributes).filter(([key]) => KEPT.includes(key))) },
    status: { value: { code: span.status.code } },
    events: { value: [] },
    links: { value: [] },
    // Whatever text a caller put in its `tracestate` header.
    spanContext: { value: () => ({ ...span.spanContext(), traceState: undefined }) },
  });
}

const cleaned = (exporter: SpanExporter): SpanExporter => ({
  export: (spans, done) => exporter.export(spans.map(withoutPrivate), done),
  shutdown: () => exporter.shutdown(),
});

/** Writes on each request and tool call how many round trips it took: the number that shows a loop of reads. */
function countRoundTrips(): SpanProcessor {
  const tallies = new WeakMap<ApiSpan, { trips: number }>();
  return {
    onStart(span, parent) {
      const above = trace.getSpan(parent);
      const tally = (above && tallies.get(above)) ?? { trips: 0 };
      if (span.attributes["db.system.name"]) tally.trips += 1;
      tallies.set(span, tally);
    },
    onEnding(span) {
      const counted = span.attributes["next.span_type"] === "BaseServer.handleRequest" || span.attributes["tap.tool"];
      if (counted) span.setAttribute("tap.round_trips", tallies.get(span)?.trips ?? 0);
    },
    onEnd() {},
    forceFlush: async () => {},
    shutdown: async () => {},
  };
}

/** One statement as the driver describes it (README of postgres, "Diagnostics channels"). */
interface Statement {
  query: string | null;
  queued: number;
  sent: number | null;
  error?: { code?: string };
}

export function observe(exporter: SpanExporter = new OTLPTraceExporter()): TracerProvider {
  const provider = new TracerProvider({
    resource: resourceFromAttributes({ "service.name": "tap" }),
    spanProcessors: [countRoundTrips(), new BatchSpanProcessor({ exporter: cleaned(exporter) })],
  });
  context.setGlobalContextManager(new AsyncLocalStorageContextManager());
  // Next hands the trace from its proxy to the page in a header; without this they are two traces.
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  trace.setGlobalTracerProvider(provider);
  const tracer = trace.getTracer("tap");
  const open = new WeakMap<object, ApiSpan>();

  const insideTool = new AsyncLocalStorage<Context>();
  const tools = tracingChannel<Context, { tool: string }>("tap:tool");
  tools.start.bindStore(insideTool, (call) => {
    const span = tracer.startSpan(`tool ${call.tool}`, { attributes: { "tap.tool": call.tool } });
    open.set(call, span);
    return trace.setSpan(context.active(), span);
  });
  tools.asyncEnd.subscribe((call) => open.get(call as object)?.end());

  const statements = tracingChannel("postgres:query");
  statements.start.subscribe((message) => {
    const statement = message as Statement;
    const options = { kind: SpanKind.CLIENT, attributes: { "db.system.name": "deltat" } };
    open.set(statement, tracer.startSpan(statementName(statement.query), options, insideTool.getStore() ?? context.active()));
  });
  statements.asyncEnd.subscribe((message) => {
    const statement = message as Statement;
    const span = open.get(statement);
    if (statement.sent !== null) span?.setAttribute("tap.waited_ms", statement.sent - statement.queued);
    if (statement.error) span?.setStatus({ code: SpanStatusCode.ERROR }).setAttribute("error.type", statement.error.code ?? "unknown");
    span?.end();
  });
  return provider;
}
