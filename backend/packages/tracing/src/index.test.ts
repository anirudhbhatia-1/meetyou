import { SpanStatusCode, trace, TraceFlags } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  exportProblemLogger,
  meetingParent,
  parseOtlpHeaders,
  recordSpan,
  resolveOtlpConfig,
  resolveTracingTarget,
  startTracing,
  traced,
  type TracingHandle,
} from './index.ts';

describe('meeting trace IDs', () => {
  it('derives the same trace for a meeting in every service, and different ones per meeting', () => {
    const a = trace.getSpanContext(meetingParent('mtg_A'));
    const again = trace.getSpanContext(meetingParent('mtg_A'));
    const b = trace.getSpanContext(meetingParent('mtg_B'));
    expect(a?.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(a?.spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(again?.traceId).toBe(a?.traceId);
    expect(b?.traceId).not.toBe(a?.traceId);
  });

  it('samples by meeting: ratio 0 never, ratio 1 always', () => {
    expect(trace.getSpanContext(meetingParent('mtg_A', 0))?.traceFlags).toBe(TraceFlags.NONE);
    expect(trace.getSpanContext(meetingParent('mtg_A', 1))?.traceFlags).toBe(TraceFlags.SAMPLED);
  });
});

describe('spans', () => {
  let exporter: InMemorySpanExporter;
  let handle: TracingHandle;

  beforeEach(() => {
    exporter = new InMemorySpanExporter();
    handle = startTracing('test', {}, new SimpleSpanProcessor({ exporter }));
  });

  afterEach(async () => {
    await handle.shutdown();
  });

  it('records spans of one meeting in one trace, with only allow-listed fields', () => {
    recordSpan('stream.admit', 'mtg_A', { sessionId: 'ses_1', speaker: 'Asha Rao' }, 1_000, 1_250);
    recordSpan('segment.store', 'mtg_A', { count: 3 }, 2_000, 2_010);
    const spans = exporter.getFinishedSpans();
    expect(spans.map((s) => s.name)).toEqual(['stream.admit', 'segment.store']);
    expect(spans[0]?.spanContext().traceId).toBe(spans[1]?.spanContext().traceId);
    expect(spans[0]?.parentSpanContext?.spanId).toBe(
      trace.getSpanContext(meetingParent('mtg_A'))?.spanId,
    );
    // A name is content: dropped. IDs and counts stay.
    expect(spans[0]?.attributes).toEqual({ sessionId: 'ses_1', meetingId: 'mtg_A' });
    expect(spans[1]?.attributes).toMatchObject({ count: 3 });
  });

  it('marks a failed span with the error class only', async () => {
    class StorageUnavailable extends Error {
      override name = 'StorageUnavailable';
    }
    await expect(
      traced('chunk.write', 'mtg_A', {}, () =>
        Promise.reject(new StorageUnavailable('bucket meetyou-private-path')),
      ),
    ).rejects.toThrow();
    const [span] = exporter.getFinishedSpans();
    expect(span?.status.code).toBe(SpanStatusCode.ERROR);
    expect(span?.status.message).toBeUndefined();
    expect(span?.attributes.errorCode).toBe('StorageUnavailable');
    expect(JSON.stringify(span?.attributes)).not.toContain('private');
  });

  it('returns the result of traced work', async () => {
    expect(await traced('job.run', 'mtg_A', { task: 'video.finalize' }, async () => 7)).toBe(7);
    expect(exporter.getFinishedSpans()[0]?.attributes).toMatchObject({ task: 'video.finalize' });
  });
});

describe('OTLP resolution and startTracing', () => {
  it('stays off without OTLP or Cloud Run env, and when TRACING=off', () => {
    expect(startTracing('api', {}).enabled).toBe(false);
    expect(startTracing('api', { K_SERVICE: 'meetyou-staging-api', TRACING: 'off' }).enabled).toBe(
      false,
    );
    expect(
      startTracing('api', {
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'https://otel.example.com/v1/traces',
        TRACING: 'off',
      }).enabled,
    ).toBe(false);
    expect(startTracing('api', { OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: '   ' }).enabled).toBe(false);
  });

  it('parses OTLP headers safely, keeping base64 padding and percent-decoding values', () => {
    expect(parseOtlpHeaders(undefined)).toEqual({});
    expect(parseOtlpHeaders('   ')).toEqual({});
    expect(
      parseOtlpHeaders('Authorization=Bearer%20tok%3D%3D, x-api-key = secret== , badpair'),
    ).toEqual({
      Authorization: 'Bearer tok==',
      'x-api-key': 'secret==',
    });
    expect(parseOtlpHeaders('x-raw=abc%ZZ,__proto__=ignored')).toEqual({ 'x-raw': 'abc%ZZ' });
  });

  it('resolves generic vs traces-specific endpoints and headers cleanly', () => {
    expect(resolveOtlpConfig({})).toBeNull();
    expect(
      resolveOtlpConfig({ OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otel.example.com:4318' }),
    ).toEqual({
      url: 'https://otel.example.com:4318/v1/traces',
      headers: {},
    });
    expect(
      resolveOtlpConfig({ OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otel.example.com/collector/' }),
    ).toEqual({
      url: 'https://otel.example.com/collector/v1/traces',
      headers: {},
    });
    expect(
      resolveOtlpConfig({
        OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otel.example.com/v1/traces/',
      }),
    ).toEqual({
      url: 'https://otel.example.com/v1/traces',
      headers: {},
    });
    expect(
      resolveOtlpConfig({
        OTEL_EXPORTER_OTLP_ENDPOINT: 'https://base.example.com',
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'https://ingest.example.com/custom/traces',
        OTEL_EXPORTER_OTLP_HEADERS: 'Authorization=Basic%20old,x-env=staging',
        OTEL_EXPORTER_OTLP_TRACES_HEADERS: 'Authorization=Bearer%20new%3D%3D',
      }),
    ).toEqual({
      url: 'https://ingest.example.com/custom/traces',
      headers: {
        Authorization: 'Bearer new==',
        'x-env': 'staging',
      },
    });
  });

  it('rejects invalid or non-HTTP OTLP endpoints without leaking URL contents', () => {
    expect(() => resolveOtlpConfig({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'not a url' })).toThrow(
      /valid HTTP or HTTPS URL/,
    );
    expect(() =>
      resolveOtlpConfig({ OTEL_EXPORTER_OTLP_ENDPOINT: 'ftp://secret-host.example.com' }),
    ).toThrow(/http: or https:/);
  });

  it('selects OTLP target on Azure/generic hosts and GCP target on Cloud Run', () => {
    expect(resolveTracingTarget({ K_SERVICE: 'meetyou-staging-api' })).toEqual({ kind: 'gcp' });
    expect(resolveTracingTarget({ CLOUD_RUN_JOB: 'meetyou-staging-worker' })).toEqual({
      kind: 'gcp',
    });
    expect(
      resolveTracingTarget({
        K_SERVICE: 'meetyou-staging-api',
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'https://otel.example.com/v1/traces',
      }),
    ).toEqual({
      kind: 'otlp',
      url: 'https://otel.example.com/v1/traces',
      headers: {},
    });
  });

  it('starts and cleanly shuts down tracing with vendor-neutral OTLP env vars', async () => {
    const handle = startTracing('api', {
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:4318',
      OTEL_EXPORTER_OTLP_HEADERS: 'x-token=test-secret',
      TRACE_SAMPLE_RATIO: '0.5',
    });
    expect(handle.enabled).toBe(true);
    await handle.shutdown();
  });
});

describe('export problems', () => {
  it('logs the error class and code only, at most once a minute, with a count', () => {
    const lines: { event: string; fields: Record<string, unknown> }[] = [];
    const logger = {
      log: (event: string, fields = {}) => lines.push({ event, fields }),
      error: (event: string, fields = {}) => lines.push({ event, fields }),
    };
    let now = 0;
    const diagLogger = exportProblemLogger(logger, () => now);
    class OTLPExporterError extends Error {
      override name = 'OTLPExporterError';
      code = 403;
    }
    diagLogger.error(
      'export failed for https://telemetry.googleapis.com',
      new OTLPExporterError('denied'),
    );
    diagLogger.error('again', new OTLPExporterError('denied'));
    now = 61_000;
    diagLogger.error('third');
    expect(lines).toEqual([
      { event: 'tracing.export_failed', fields: { code: 'OTLPExporterError:403', count: 1 } },
      { event: 'tracing.export_failed', fields: { code: 'otel', count: 2 } },
    ]);
    expect(JSON.stringify(lines)).not.toContain('googleapis');
  });
});
