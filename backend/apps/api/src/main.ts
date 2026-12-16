import { Db, createPgPool } from '@meetyou/db';
import { createLlmProvider } from '@meetyou/providers';
import { startTracing } from '@meetyou/tracing';
import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import {
  connectRedis,
  RedisIdempotencyStore,
  RedisRateLimitStore,
} from './middleware/redis-stores.ts';

async function main() {
  const config = loadConfig();
  const tracing = startTracing('api');

  if (config.env === 'staging' || config.env === 'production') {
    if (!config.databaseUrl) {
      throw new Error(`DATABASE_URL is required in ${config.env}`);
    }
    if (!config.authSigningJwks) {
      throw new Error(`AUTH_SIGNING_JWKS is required in ${config.env}`);
    }
  }

  let db: Db | undefined;
  if (config.databaseUrl) {
    const pool = createPgPool(config.databaseUrl);
    db = new Db(pool);
    // Refuse a role that bypasses row-level security (ARCHITECTURE §11.3, STAGING_SETUP §6).
    await db.assertRowSecurityEnforced();
  }

  // LLM_PROVIDER / GEMINI_* from the environment; the free-key guard runs here (ADR-0001 §7).
  const llm = createLlmProvider({
    ...process.env,
    APP_ENV: config.env === 'test' ? 'ci' : config.env,
  });

  // Shared across API replicas (S5-H2); without REDIS_URL each replica counts on its own.
  const redis = config.redisUrl === undefined ? undefined : connectRedis(config.redisUrl);
  if (redis !== undefined) await redis.connect();

  const app = await buildApp({
    db,
    config,
    llm,
    ...(redis !== undefined
      ? {
          redis,
          rateLimitStore: new RedisRateLimitStore(redis),
          idempotencyStore: new RedisIdempotencyStore(redis),
        }
      : {}),
  });

  const address = await app.listen({
    port: config.port,
    host: config.host,
  });

  app.log.info({ address, env: config.env, redis: redis !== undefined }, 'Zeno API server started');

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'Shutting down API server...');
    await app.close();
    if (db) {
      await db.destroy();
    }
    await redis?.quit();
    await tracing.shutdown();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('Fatal API server startup error:', err);
  process.exit(1);
});
