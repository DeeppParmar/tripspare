import type { NextFunction, Request, Response } from 'express';
import { query } from '../db/pool.js';
import { sha256Hex } from '../utils/crypto.js';
import { AppError } from '../utils/errors.js';

export async function checkIdempotency(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const key = req.header('idempotency-key')?.trim();
  if (!key) return next();

  const actor = req.user?.id ?? 'anonymous';
  const endpoint = `${req.method}:${req.baseUrl}${req.path}`;
  const reqHash = sha256Hex(JSON.stringify(req.body ?? {}));

  try {
    const existing = await query<{
      request_hash: string;
      status_code: number;
      response_body: unknown;
    }>(
      'SELECT request_hash, status_code, response_body FROM idempotency_keys WHERE key = $1 AND user_id = $2 AND endpoint = $3',
      [key, actor, endpoint]
    );

    if (existing.rowCount > 0) {
      const row = existing.rows[0];
      if (row.request_hash !== reqHash) {
        return next(
          new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key was reused with a different request payload')
        );
      }
      res.setHeader('x-idempotent-replay', 'true');
      res.status(row.status_code).json(row.response_body);
      return;
    }

    const originalJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (res.statusCode >= 200 && res.statusCode < 500) {
        void query(
          `INSERT INTO idempotency_keys (key, user_id, endpoint, request_hash, status_code, response_body)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb) ON CONFLICT DO NOTHING`,
          [key, actor, endpoint, reqHash, res.statusCode, JSON.stringify(body)]
        ).catch(() => undefined);
      }
      return originalJson(body);
    }) as Response['json'];

    next();
  } catch (err) {
    next(err);
  }
}
