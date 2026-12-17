import { createHash } from 'node:crypto';

import {
  diag,
  DiagLogLevel,
  ROOT_CONTEXT,
  SpanStatusCode,
  trace,
  TraceFlags,
  type Attributes,
  type Context,
  type DiagLogger,
  type Tracer,
} from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  BatchSpanProcessor,
  ParentBasedSampler,
  TracerProvider,
  TraceIdRatioBasedSampler,
  type SpanProcessor,
} from '@opentelemetry/sdk-trace';
import { createLogger, errorCode, safeField, type Logger } from '@meetyou/log';
import { GoogleAuth } from 'google-auth-library';

/**
 * Tracing (S2-11, ARCHITECTURE §20): session start → stream → STT → segment write, and each worker
 * job, as spans in **one trace per meeting**. The trace ID is derived from the meeting ID, so the
 * API, gateway and worker join the same trace without passing context between them, and all three
 * make the same sampling decision. Spans are recorded with explicit times (no async context).
 * Attributes follow the log allow-list (`@meetyou/log`): IDs, counts, codes, never content.
 *
 * Export targets (in precedence order, unless `TRACING=off`):
 * 1. Vendor-neutral OTLP over HTTP/protobuf (Azure Container Apps, generic hosts, or custom
 *    collector) when `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` or `OTEL_EXPORTER_OTLP_ENDPOINT` is set,
 *    with optional `OTEL_EXPORTER_OTLP_TRACES_HEADERS` / `OTEL_EXPORTER_OTLP_HEADERS`.
 * 2. Google Cloud's Telemetry API (`telemetry.googleapis.com`) on Cloud Run (`K_SERVICE` or
 *    `CLOUD_RUN_JOB`), authenticated with Application Default Credentials.
 */

const TRACER = 'meetyou';
const OTLP_TRACES_URL = 'https://telemetry.googleapis.com/v1/traces';

export type SpanFields = Record<string, string | number | boolean | null | undefined>;

let sampleRatio = 1;
let provider: TracerProvider | undefined;

function tracer(): Tracer {
  return trace.getTracer(TRACER);
}

function attributes(fields: SpanFields): Attributes {
  const kept: Attributes = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined && value !== null && safeField(key, value)) kept[key] = value;
  }
  return kept;
}

/** The meeting's trace as a remote parent: same IDs and sampling in every service. */
export function meetingParent(meetingId: string, ratio = sampleRatio): Context {
  const hash = createHash('sha256').update(`meetyou-trace:${meetingId}`).digest('hex');
  const sampled = parseInt(hash.slice(48, 56), 16) / 0x1_0000_0000 < ratio;
  return trace.setSpanContext(ROOT_CONTEXT, {
    traceId: hash.slice(0, 32),
    spanId: hash.slice(32, 48),
    traceFlags: sampled ? TraceFlags.SAMPLED : TraceFlags.NONE,
    isRemote: true,
  });
}

/** Records one finished span in the meeting's trace. `error` marks it failed (class/code only). */
export function recordSpan(
  name: string,
  meetingId: string,
  fields: SpanFields,
  startMs: number,
  endMs: number = Date.now(),
  error?: unknown,
): void {
  const span = tracer().startSpan(
    name,
    { startTime: startMs, attributes: attributes({ ...fields, meetingId }) },
    meetingParent(meetingId),
  );
  if (error !== undefined) {
    span.setAttribute('errorCode', errorCode(error));
    span.setStatus({ code: SpanStatusCode.ERROR });
  }
  span.end(endMs);
}

/** Runs `work` and records it as a span in the meeting's trace, failed if it throws. */
export async function traced<T>(
  name: string,
  meetingId: string,
  fields: SpanFields,
  work: () => Promise<T>,
): Promise<T> {
  const startMs = Date.now();
  try {
    const result = await work();
    recordSpan(name, meetingId, fields, startMs);
    return result;
  } catch (error) {
    recordSpan(name, meetingId, fields, startMs, Date.now(), error);
    throw error;
  }
}

const REPORT_EVERY_MS = 60_000;

/**
 * OpenTelemetry reports its own problems (a refused or timed-out export) through `diag`, which is
 * silent by default, so spans could vanish unnoticed. This logs them as content-free lines — the
 * error class and code only (`OTLPExporterError:403`), never the message — at most once a minute
 * per level, with how many were folded into it.
 */
export function exportProblemLogger(
  logger: Logger = createLogger('tracing'),
  now: () => number = Date.now,
): DiagLogger {
  const reporter = (event: string, write: Logger['log']) => {
    let lastMs = -Infinity;
    let folded = 0;
    return (...args: unknown[]): void => {
      folded += 1;
      if (now() - lastMs < REPORT_EVERY_MS) return;
      lastMs = now();
      const error = args.find((arg) => arg instanceof Error);
      write(event, { code: error === undefined ? 'otel' : errorCode(error), count: folded });
      folded = 0;
    };
  };
  const ignore = (): void => undefined;
  return {
    error: reporter('tracing.export_failed', logger.error),
    warn: reporter('tracing.warning', logger.log),
    info: ignore,
    debug: ignore,
    verbose: ignore,
  };
}

export interface TracingHandle {
  enabled: boolean;
  /** Flushes buffered spans; call on SIGTERM (Cloud Run / Container Apps grace period). */
  shutdown(): Promise<void>;
}

export interface OtlpConfig {
  url: string;
  headers: Record<string, string>;
}

export type TracingTarget =
  { kind: 'otlp'; url: string; headers: Record<string, string> } | { kind: 'gcp' };

function validateHttpUrl(raw: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('OTLP endpoint must be a valid HTTP or HTTPS URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('OTLP endpoint must use http: or https:');
  }
  return parsed;
}

/**
 * Parses OTLP comma-separated `key=value` header lists (`OTEL_EXPORTER_OTLP[_TRACES]_HEADERS`),
 * splitting on the first `=` so base64 padding survives and percent-decoding values safely.
 */
export function parseOtlpHeaders(raw: string | undefined): Record<string, string> {
  const trimmed = raw?.trim();
  if (!trimmed) return {};
  const headers: Record<string, string> = {};
  for (const pair of trimmed.split(',')) {
    const entry = pair.trim();
    const eq = entry.indexOf('=');
    if (eq <= 0) continue;
    const key = entry.slice(0, eq).trim();
    if (!key || /[\r\n\s]/.test(key)) continue;
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const rawVal = entry.slice(eq + 1).trim();
    if (/[\r\n]/.test(rawVal)) continue;
    let value: string;
    try {
      value = decodeURIComponent(rawVal);
    } catch {
      value = rawVal;
    }
    if (/[\r\n]/.test(value)) continue;
    headers[key] = value;
  }
  return headers;
}

/**
 * Resolves explicit vendor-neutral OTLP configuration from standard OpenTelemetry env vars.
 * `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` is used verbatim; `OTEL_EXPORTER_OTLP_ENDPOINT` gets
 * `/v1/traces` appended unless already present. Signal-specific headers override generic ones.
 */
export function resolveOtlpConfig(env: NodeJS.ProcessEnv = process.env): OtlpConfig | null {
  const tracesEndpoint = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?.trim() ?? '';
  const baseEndpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim() ?? '';
  if (!tracesEndpoint && !baseEndpoint) return null;

  let url: string;
  if (tracesEndpoint) {
    url = validateHttpUrl(tracesEndpoint).toString();
  } else {
    const parsed = validateHttpUrl(baseEndpoint);
    const path = parsed.pathname.replace(/\/+$/, '');
    parsed.pathname = path.endsWith('/v1/traces') ? path : `${path}/v1/traces`;
    url = parsed.toString();
  }

  return {
    url,
    headers: {
      ...parseOtlpHeaders(env.OTEL_EXPORTER_OTLP_HEADERS),
      ...parseOtlpHeaders(env.OTEL_EXPORTER_OTLP_TRACES_HEADERS),
    },
  };
}

/** Determines whether tracing should export to OTLP, GCP Telemetry API, or stay disabled. */
export function resolveTracingTarget(env: NodeJS.ProcessEnv = process.env): TracingTarget | null {
  if (env.TRACING === 'off') return null;
  const otlp = resolveOtlpConfig(env);
  if (otlp !== null) return { kind: 'otlp', ...otlp };
  if (env.K_SERVICE !== undefined || env.CLOUD_RUN_JOB !== undefined) {
    return { kind: 'gcp' };
  }
  return null;
}

/**
 * Turns tracing on when a standard OTLP traces endpoint is configured (`OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`
 * or `OTEL_EXPORTER_OTLP_ENDPOINT`) or inside Cloud Run (`K_SERVICE` / `CLOUD_RUN_JOB`), unless
 * `TRACING=off`. `TRACE_SAMPLE_RATIO` (0–1, default 1) is the share of meetings traced. Elsewhere
 * (local, tests) the OpenTelemetry API stays a no-op. `processor` replaces the exporter in tests.
 */
export function startTracing(
  service: string,
  env: NodeJS.ProcessEnv = process.env,
  processor?: SpanProcessor,
): TracingHandle {
  const target = processor === undefined ? resolveTracingTarget(env) : null;
  if (processor === undefined && target === null) {
    return { enabled: false, shutdown: async () => undefined };
  }
  const ratio = Number(env.TRACE_SAMPLE_RATIO ?? '1');
  sampleRatio = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 1;
  const spanProcessor =
    processor ??
    new BatchSpanProcessor({
      exporter: target?.kind === 'otlp' ? otlpExporter(target) : cloudExporter(),
    });
  provider = new TracerProvider({
    resource: resourceFromAttributes({
      'service.name': service,
      // Only Cloud Run Telemetry API export needs gcp.project_id from ADC; avoid metadata probes on Azure.
      ...(target?.kind === 'gcp' ? { 'gcp.project_id': getGoogleAuth().getProjectId() } : {}),
    }),
    sampler: new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(sampleRatio) }),
    spanProcessors: [spanProcessor],
  });
  trace.setGlobalTracerProvider(provider);
  if (processor === undefined) diag.setLogger(exportProblemLogger(), DiagLogLevel.WARN);
  const active = provider;
  return {
    enabled: true,
    shutdown: async () => {
      await active.shutdown();
      trace.disable();
      diag.disable();
      provider = undefined;
    },
  };
}

let cachedAuth: GoogleAuth | undefined;
function getGoogleAuth(): GoogleAuth {
  cachedAuth ??= new GoogleAuth({ scopes: 'https://www.googleapis.com/auth/cloud-platform' });
  return cachedAuth;
}

function otlpExporter(config: OtlpConfig): OTLPTraceExporter {
  return new OTLPTraceExporter({
    url: config.url,
    ...(Object.keys(config.headers).length > 0 ? { headers: config.headers } : {}),
  });
}

/** OTLP exporter with a fresh OAuth token per export (tokens expire after an hour). */
function cloudExporter(): OTLPTraceExporter {
  const auth = getGoogleAuth();
  return new OTLPTraceExporter({
    url: OTLP_TRACES_URL,
    headers: async () => {
      const client = await auth.getClient();
      return Object.fromEntries((await client.getRequestHeaders()).entries());
    },
  });
}
