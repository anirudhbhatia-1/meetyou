import process from 'node:process';

import { Db } from './db.ts';
import { migrate } from './migrate.ts';
import { createPgPool, pgRunner } from './pg.ts';

/**
 * CI check against a real Postgres (S5-C1; PGlite runs the unit tests): as a non-superuser role
 * like staging's `meetyou_app`, the migrations apply from empty, a second run finds nothing to do,
 * the role cannot bypass row-level security, and every table forces it.
 *   DATABASE_URL=postgres://meetyou_app:…@localhost:5432/meetyou node …/migrate-check.ts
 */
const url = process.env.DATABASE_URL;
if (url === undefined || url === '') {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}
const pool = createPgPool(url, 2);
try {
  const client = await pool.connect();
  try {
    const first = await migrate(pgRunner(client));
    if (first.length === 0) throw new Error('expected an empty database');
    const second = await migrate(pgRunner(client));
    if (second.length !== 0) throw new Error(`re-run applied ${second.join(', ')}`);
    const { rows } = await client.query<{ relname: string }>(
      `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r' and c.relname <> 'schema_migrations'
          and not (c.relrowsecurity and c.relforcerowsecurity)
        order by c.relname`,
    );
    if (rows.length > 0) {
      throw new Error(`tables without forced RLS: ${rows.map((r) => r.relname).join(', ')}`);
    }
    console.log(`migrations: ${first.length} applied, re-run clean, RLS forced on every table`);
  } finally {
    client.release();
  }
  await new Db(pool).assertRowSecurityEnforced();
} finally {
  await pool.end();
}
