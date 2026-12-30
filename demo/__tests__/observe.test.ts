import { afterAll, describe, expect, mock, test } from "bun:test";
import { tracingChannel } from "node:diagnostics_channel";
import { context, propagation, SpanKind, trace } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import { DeltaT } from "@open-deltat/client";
import { observe, statementName } from "../lib/observe";

const SECRETS = ["01KQ7ZJ0M3GUESTBOOKING", "anna@example.com", "Anna Beispiel", "dtp_pass", "Cologne", "manage-key"];

const exporter = new InMemorySpanExporter();
const provider = observe(exporter);
const sent = async () => {
  await provider.forceFlush();
  const spans = exporter.getFinishedSpans();
  exporter.reset();
  return spans;
};
afterAll(() => provider.shutdown());

describe("the name of a round trip", () => {
  test.each([
    ["SELECT * FROM availability WHERE resource_id = $1 AND start >= $2", "SELECT availability"],
    ['INSERT INTO holds (id, resource_id, start, "end", expires_at) VALUES ($1, $2, $3, $4, $5)', "INSERT holds"],
    ["UPDATE holds SET booking_id = $1, label = $2 WHERE id = $3", "UPDATE holds"],
    ["DELETE FROM bookings WHERE id = $1", "DELETE bookings"],
    ['LISTEN "resource_01KQ7ZJ0M3GUESTBOOKING"', "LISTEN"],
    ["anna@example.com", "other"],
    [null, "other"],
  ])("%p is %p", (text, name) => expect(statementName(text)).toBe(name));
});

// The real driver, so that an update of it that stops publishing turns this red. Nothing listens on
// port 1: the driver still says what it wanted to send, and that it failed.
const nobody = () => new DeltaT({ host: "127.0.0.1", port: 1 });

test("a round trip hangs under the request that made it, and the request says how many it took", async () => {
  const dt = nobody();
  const request = { attributes: { "next.span_type": "BaseServer.handleRequest" }, kind: SpanKind.SERVER };
  await trace.getTracer("next").startActiveSpan("GET /b/[id]", request, async (span) => {
    await dt.bookings.get(SECRETS[0] ?? "").catch(() => null);
    await tracingChannel("tap:tool").tracePromise(() => dt.holds.release(SECRETS[0] ?? "").catch(() => null), { tool: "release_held_time" });
    span.end();
  });
  const spans = await sent();
  const named = (name: string) => spans.find((s) => s.name === name);
  const [page, tool, read, release] = ["GET /b/[id]", "tool release_held_time", "SELECT bookings", "DELETE holds"].map(named);
  expect(read?.parentSpanContext?.spanId).toBe(page?.spanContext().spanId ?? "missing");
  expect(tool?.parentSpanContext?.spanId).toBe(page?.spanContext().spanId ?? "missing");
  expect(release?.parentSpanContext?.spanId).toBe(tool?.spanContext().spanId ?? "missing");
  expect(page?.attributes["tap.round_trips"]).toBe(2);
  expect(read?.attributes["error.type"]).toBe("ECONNREFUSED");
});

test("nothing private leaves the site, wherever Next or an error puts it", async () => {
  const all = SECRETS.join(" ");
  const caller = { traceparent: `00-${"a".repeat(32)}-${"b".repeat(16)}-01`, tracestate: `x=${SECRETS[0]}` };
  const options = {
    attributes: { "next.span_type": "AppRender.fetch", "http.url": all, "http.target": all, "next.span_name": all, "http.method": "GET" },
    links: [{ context: { traceId: "1".repeat(32), spanId: "1".repeat(16), traceFlags: 1 }, attributes: { of: all } }],
  };
  const span = trace.getTracer("next").startSpan(`fetch GET https://api.example.org/${all}`, options, propagation.extract(context.active(), caller));
  span.recordException(new Error(all));
  span.setStatus({ code: 2, message: all });
  span.end();
  await nobody().bookings.create([{ resourceId: SECRETS[0] ?? "", start: 1, end: 2, label: all }]).catch(() => null);

  const spans = await sent();
  expect(spans.map((s) => s.name)).toEqual(["fetch", "INSERT bookings"]);
  // The very bytes that leave the site.
  const bodies: string[] = [];
  const collector = Bun.serve({ port: 0, fetch: async (req) => (bodies.push(await req.text()), Response.json({})) });
  await new Promise((done) => new OTLPTraceExporter({ url: collector.url.href }).export([...spans], done));
  await collector.stop(true);
  const leaving = bodies.join();
  expect(SECRETS.filter((secret) => leaving.includes(secret))).toEqual([]);
  expect(leaving).toContain("GET");
});

test("off unless there is somewhere to send to", async () => {
  const started = mock(() => {});
  mock.module("../lib/observe", () => ({ observe: started }));
  const { register } = await import("../instrumentation");
  const before = process.env;
  const runs = [];
  for (const endpoint of [undefined, "  ", "http://localhost:4318"]) {
    process.env = { ...before, NEXT_RUNTIME: "nodejs", OTEL_EXPORTER_OTLP_ENDPOINT: endpoint };
    await register();
    runs.push(started.mock.calls.length);
  }
  process.env = before;
  expect(runs).toEqual([0, 0, 1]);
});
