import process from 'node:process';

import { parseSealingKeys } from '@meetyou/auth';
import { createPgPool } from '@meetyou/db';
import { createLogger } from '@meetyou/log';
import { createLlmProvider, createProviders } from '@meetyou/providers';
import { bucketFromEnv } from '@meetyou/storage';
import { startTracing } from '@meetyou/tracing';

import { loadWorkerEnv } from './config.ts';
import { runWorker } from './worker.ts';

/**
 * Background worker (S2-06): `node backend/apps/worker/src/main.ts`, with DATABASE_URL and
 * GCS_AUDIO_BUCKET (STAGING_SETUP §9). graphile-worker stops gracefully on SIGTERM (ADR-0005 §3.2).
 */
let env;
let batchStt;
try {
  env = loadWorkerEnv(process.env);
  batchStt = env.BATCH_TRANSCRIPTION === 'on' ? createProviders(process.env).batch : null;
  if (env.BATCH_TRANSCRIPTION === 'on' && batchStt === null) {
    throw new Error('worker: BATCH_TRANSCRIPTION=on needs STT_PROVIDER and its key');
  }
} catch (error: unknown) {
  console.error(error instanceof Error ? error.message : 'worker: bad configuration');
  process.exit(1);
}

const tracing = startTracing('worker');
const pool = createPgPool(env.DATABASE_URL);
const worker = await runWorker({
  pool,
  // loadWorkerEnv refused a configuration without a bucket.
  bucket: bucketFromEnv(process.env) as NonNullable<ReturnType<typeof bucketFromEnv>>,
  port: env.PORT,
  concurrency: env.WORKER_CONCURRENCY,
  // LLM_PROVIDER / GEMINI_* (STAGING_SETUP §9.4); the free-key guard runs here (ADR-0001 §7).
  llm: createLlmProvider(process.env),
  batchStt,
  captionCompleteness: env.CAPTION_COMPLETENESS === 'on',
  calendar: {
    google:
      env.GOOGLE_CLIENT_ID !== undefined && env.GOOGLE_CLIENT_SECRET !== undefined
        ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }
        : null,
    sealingKeys: parseSealingKeys(env.CALENDAR_TOKEN_KEYS),
  },
});
createLogger('worker').log('worker.started', { appEnv: env.APP_ENV, port: env.PORT });
await worker.runner.promise;
await worker.stop();
await tracing.shutdown();
