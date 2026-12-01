/**
 * Optional OpenTelemetry bootstrap. Import first in a service's main.ts. When
 * OTEL_EXPORTER_OTLP_ENDPOINT is unset (tests, Docker-free harness) this is a no-op so
 * tests stay fast; in compose/prod it exports traces to the collector (Jaeger/Tempo).
 * Correlation IDs are always propagated regardless (http.ts, events.ts).
 */
export async function startTracing(serviceName: string): Promise<() => Promise<void>> {
  const endpoint = process.env['OTEL_EXPORTER_OTLP_ENDPOINT'];
  if (!endpoint) return async () => undefined;
  const { NodeSDK } = await import('@opentelemetry/sdk-node');
  const { OTLPTraceExporter } = await import('@opentelemetry/exporter-trace-otlp-http');
  const { HttpInstrumentation } = await import('@opentelemetry/instrumentation-http');
  const { PgInstrumentation } = await import('@opentelemetry/instrumentation-pg');
  const sdk = new NodeSDK({
    serviceName,
    traceExporter: new OTLPTraceExporter({ url: `${endpoint}/v1/traces` }),
    instrumentations: [new HttpInstrumentation({ ignoreIncomingRequestHook: (r) => !!r.url?.startsWith('/health') }), new PgInstrumentation()],
  });
  sdk.start();
  return () => sdk.shutdown();
}
