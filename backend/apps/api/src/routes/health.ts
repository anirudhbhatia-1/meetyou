import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { sql } from 'kysely';
import type { Db } from '@meetyou/db';

export type DependencyStatus = 'ok' | 'skipped' | 'error';

export interface RedisProbe {
  ping(): Promise<unknown>;
}

export interface HealthRouteOptions {
  db?: Db;
  redis?: RedisProbe;
  version?: string;
  probeTimeoutMs?: number;
}

export interface HealthResponse {
  status: 'ok' | 'degraded';
  uptimeSeconds: number;
  timestamp: string;
  version: string;
  db: DependencyStatus;
  redis: DependencyStatus;
}

const DEFAULT_PROBE_TIMEOUT_MS = 2_000;

async function checkDependency(
  check: (() => Promise<unknown>) | undefined,
  timeoutMs: number,
  onError: (code: string) => void,
): Promise<DependencyStatus> {
  if (check === undefined) return 'skipped';
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = Promise.resolve().then(check);
    // Avoid unhandled rejection if the timeout wins the race before `work` rejects.
    work.catch(() => undefined);
    await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('health_probe_timeout')), timeoutMs);
      }),
    ]);
    return 'ok';
  } catch (err) {
    const code =
      err instanceof Error
        ? err.message === 'health_probe_timeout'
          ? err.message
          : err.name
        : 'unknown';
    onError(code);
    return 'error';
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

const dependencySchema = () => ({ type: 'string', enum: ['ok', 'skipped', 'error'] });

export const healthRoutes: FastifyPluginAsync<HealthRouteOptions> = async (fastify, options) => {
  const { db, redis, version = '0.1.0', probeTimeoutMs = DEFAULT_PROBE_TIMEOUT_MS } = options;

  const healthHandler = async (): Promise<HealthResponse> => {
    const [dbStatus, redisStatus] = await Promise.all([
      checkDependency(
        db
          ? () =>
              db.inWorkspace('ws_01000000000000000000000000', async (tx) => {
                await sql`SELECT 1`.execute(tx);
              })
          : undefined,
        probeTimeoutMs,
        (code) => fastify.log.warn({ component: 'db', code }, 'Health dependency check failed'),
      ),
      checkDependency(redis ? () => redis.ping() : undefined, probeTimeoutMs, (code) =>
        fastify.log.warn({ component: 'redis', code }, 'Health dependency check failed'),
      ),
    ]);

    const isHealthy = dbStatus !== 'error' && redisStatus !== 'error';

    return {
      status: isHealthy ? 'ok' : 'degraded',
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
      version,
      db: dbStatus,
      redis: redisStatus,
    };
  };

  const schema = {
    tags: ['health'],
    summary: 'Service health and readiness check',
    description:
      'Returns service liveness, uptime, version, and database/Redis connectivity status.',
    response: {
      200: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['ok', 'degraded'] },
          uptimeSeconds: { type: 'number' },
          timestamp: { type: 'string', format: 'date-time' },
          version: { type: 'string' },
          db: dependencySchema(),
          redis: dependencySchema(),
        },
        required: ['status', 'uptimeSeconds', 'timestamp', 'version', 'db', 'redis'],
      },
      503: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['degraded'] },
          uptimeSeconds: { type: 'number' },
          timestamp: { type: 'string', format: 'date-time' },
          version: { type: 'string' },
          db: dependencySchema(),
          redis: dependencySchema(),
        },
        required: ['status', 'uptimeSeconds', 'timestamp', 'version', 'db', 'redis'],
      },
    },
  };

  const respond = async (_request: FastifyRequest, reply: FastifyReply) => {
    const result = await healthHandler();
    if (result.status === 'degraded') {
      reply.status(503);
    }
    return result;
  };

  // Root health probe (e.g. for Container Apps HTTP liveness probe)
  fastify.get('/health', { schema }, respond);

  // Versioned health probe (ARCHITECTURE §12)
  fastify.get('/v1/health', { schema }, respond);
};
