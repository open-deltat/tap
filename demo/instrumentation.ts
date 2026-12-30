// Off unless somebody names a place to send traces to. Without it nothing below is loaded, and the
// Postgres driver publishes nothing because nobody listens (lib/observe.ts).
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs" || !process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim()) return;
  const { observe } = await import("./lib/observe");
  observe();
}
