import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rawExec, rawQuery } from './pool.js';
import { logger } from '../utils/logger.js';

function resolveMigrationsDir(): string {
  const candidates = [
    path.resolve(process.cwd(), 'db', 'migrations'),
    path.resolve(process.cwd(), '..', 'db', 'migrations'),
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'db', 'migrations'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  throw new Error('Unable to locate db/migrations directory');
}

export async function runMigrations(): Promise<void> {
  const existsRes = await rawQuery<{ tbl: string | null }>("SELECT to_regclass('public._migrations')::text AS tbl");
  if (!existsRes.rows[0]?.tbl) {
    await rawExec(`
      CREATE TABLE IF NOT EXISTS _migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
  }

  const dir = resolveMigrationsDir();
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();

  for (const file of files) {
    const existing = await rawQuery<{ filename: string }>(
      'SELECT filename FROM _migrations WHERE filename = $1',
      [file]
    );
    if (existing.rowCount > 0) continue;

    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    await rawExec(sql);
    await rawQuery('INSERT INTO _migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING', [file]);
    logger.info({ migration: file }, 'Applied database migration');
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  runMigrations()
    .then(() => {
      logger.info('Migrations completed');
      process.exit(0);
    })
    .catch((err) => {
      logger.error({ err }, 'Migration failed');
      process.exit(1);
    });
}
