import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { env } from '../config/env.js';

// Return PostgreSQL DATE (OID 1082) as raw YYYY-MM-DD strings without local timezone shift.
pg.types.setTypeParser(1082, (val: string) => val);

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface DbClient {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
}

let pgPool: pg.Pool | null = null;
let pgliteInstance: PGlite | null = null;
let pgliteTxQueue: Promise<unknown> = Promise.resolve();
let initPromise: Promise<void> | null = null;
let initDone = false;

function resolvePgliteDir(): string | undefined {
  if (process.env.PGLITE_DATA_DIR) return process.env.PGLite_DATA_DIR ?? process.env.PGLITE_DATA_DIR;
  if (process.env.NODE_ENV === 'test') return undefined;
  if (env.isVercel) return '/tmp/.tripsphere-pglite';
  const cwd = process.cwd();
  const root = fs.existsSync(path.join(cwd, 'db', 'migrations')) ? cwd : path.resolve(cwd, '..');
  return path.join(root, '.local-pglite');
}

export function buildPgPoolConfig(connectionUrl: string, max: number): pg.PoolConfig {
  const trimmed = connectionUrl.trim();
  const match = trimmed.match(/^(postgres(?:ql)?):\/\/(.+)$/i);
  if (match) {
    const rest = match[2];
    const atIdx = rest.lastIndexOf('@');
    if (atIdx !== -1) {
      const creds = rest.slice(0, atIdx);
      const hostAndPath = rest.slice(atIdx + 1);
      const colonIdx = creds.indexOf(':');
      if (colonIdx !== -1) {
        const rawUser = creds.slice(0, colonIdx);
        const rawPassword = creds.slice(colonIdx + 1);
        const slashIdx = hostAndPath.indexOf('/');
        const hostPort = slashIdx === -1 ? hostAndPath : hostAndPath.slice(0, slashIdx);
        const pathAndQuery = slashIdx === -1 ? 'postgres' : hostAndPath.slice(slashIdx + 1);
        const qIdx = pathAndQuery.indexOf('?');
        const dbName = (qIdx === -1 ? pathAndQuery : pathAndQuery.slice(0, qIdx)) || 'postgres';
        const lastColon = hostPort.lastIndexOf(':');
        const host = lastColon === -1 ? hostPort : hostPort.slice(0, lastColon);
        const port = lastColon === -1 ? 5432 : Number(hostPort.slice(lastColon + 1)) || 5432;
        const safeDecode = (val: string) => {
          try {
            return decodeURIComponent(val);
          } catch {
            return val;
          }
        };
        const useSsl = host !== 'localhost' && host !== '127.0.0.1';
        return {
          host,
          port,
          user: safeDecode(rawUser),
          password: safeDecode(rawPassword),
          database: dbName,
          max,
          ssl: useSsl ? { rejectUnauthorized: false } : undefined,
        };
      }
    }
  }
  const useSsl = !trimmed.includes('localhost') && !trimmed.includes('127.0.0.1');
  return {
    connectionString: trimmed,
    max,
    ssl: useSsl ? { rejectUnauthorized: false } : undefined,
  };
}

async function getRawClient(): Promise<{ kind: 'pg'; pool: pg.Pool } | { kind: 'pglite'; db: PGlite }> {
  if (env.databaseUrl) {
    if (!pgPool) {
      pgPool = new pg.Pool(buildPgPoolConfig(env.databaseUrl, env.isVercel ? 5 : 20));
    }
    return { kind: 'pg', pool: pgPool };
  }

  if (!pgliteInstance) {
    const dir = resolvePgliteDir();
    if (dir) {
      fs.mkdirSync(dir, { recursive: true });
      pgliteInstance = new PGlite(dir);
    } else {
      pgliteInstance = new PGlite();
    }
    await pgliteInstance.waitReady;
  }
  return { kind: 'pglite', db: pgliteInstance };
}

export async function rawQuery<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = []
): Promise<QueryResult<T>> {
  const client = await getRawClient();
  if (client.kind === 'pg') {
    const res = await client.pool.query(sql, params);
    return { rows: res.rows as T[], rowCount: res.rowCount ?? res.rows.length };
  }
  const res = await client.db.query<T>(sql, params);
  return { rows: res.rows, rowCount: res.rows.length > 0 ? res.rows.length : (res.affectedRows ?? 0) };
}

export async function rawExec(sql: string): Promise<void> {
  const client = await getRawClient();
  if (client.kind === 'pg') {
    await client.pool.query(sql);
    return;
  }
  await client.db.exec(sql);
}

export async function ensureDbReady(): Promise<void> {
  if (initDone) return;
  if (!initPromise) {
    initPromise = (async () => {
      const { runMigrations } = await import('./migrate.js');
      const { seedIfEmpty } = await import('./seed.js');
      await runMigrations();
      await seedIfEmpty();
      initDone = true;
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

export async function query<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = []
): Promise<QueryResult<T>> {
  await ensureDbReady();
  return rawQuery<T>(sql, params);
}

export async function withTransaction<T>(fn: (db: DbClient) => Promise<T>): Promise<T> {
  await ensureDbReady();
  const client = await getRawClient();

  if (client.kind === 'pg') {
    const conn = await client.pool.connect();
    try {
      await conn.query('BEGIN');
      const wrapped: DbClient = {
        async query<R = Record<string, unknown>>(sql: string, params: unknown[] = []) {
          const res = await conn.query(sql, params);
          return { rows: res.rows as R[], rowCount: res.rowCount ?? res.rows.length };
        },
      };
      const result = await fn(wrapped);
      await conn.query('COMMIT');
      return result;
    } catch (err) {
      await conn.query('ROLLBACK');
      throw err;
    } finally {
      conn.release();
    }
  }

  // PGlite uses a single connection; serialize transactions cleanly so concurrent requests
  // queue rather than colliding with nested BEGIN statements.
  const runTx = pgliteTxQueue.then(() =>
    client.db.transaction(async (tx) => {
      const wrapped: DbClient = {
        async query<R = Record<string, unknown>>(sql: string, params: unknown[] = []) {
          const res = await tx.query<R>(sql, params);
          return { rows: res.rows, rowCount: res.rows.length > 0 ? res.rows.length : (res.affectedRows ?? 0) };
        },
      };
      return fn(wrapped);
    })
  );
  pgliteTxQueue = runTx.catch(() => undefined);
  return runTx;
}

export async function closeDb(): Promise<void> {
  if (pgPool) {
    await pgPool.end();
    pgPool = null;
  }
  if (pgliteInstance) {
    await pgliteInstance.close();
    pgliteInstance = null;
  }
  initPromise = null;
  initDone = false;
}
