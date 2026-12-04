import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import YAML from 'yaml';
import { env } from './config/env.js';
import { rawQuery } from './db/pool.js';
import { requestIdMiddleware } from './middleware/requestId.js';
import { adminRouter } from './modules/admin/routes.js';
import { authRouter } from './modules/auth/routes.js';
import { bookingsRouter } from './modules/bookings/routes.js';
import { catalogRouter } from './modules/catalog/routes.js';
import { hostRouter } from './modules/host/routes.js';
import { supportRouter } from './modules/support/routes.js';
import { AppError } from './utils/errors.js';
import { logger } from './utils/logger.js';
import { appMetrics } from './utils/metrics.js';

function resolveOpenApiPath(): string | null {
  const candidates = [
    path.resolve(process.cwd(), 'docs', 'openapi.yaml'),
    path.resolve(process.cwd(), '..', 'docs', 'openapi.yaml'),
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'openapi.yaml'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(
    cors({
      origin: true,
      credentials: true,
    })
  );
  app.use(cookieParser());
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as unknown as { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    })
  );
  app.use(requestIdMiddleware);

  const authLimiter = rateLimit({
    windowMs: 60_000,
    limit: env.nodeEnv === 'test' ? 1000 : 60,
    standardHeaders: true,
    legacyHeaders: false,
  });

  app.get('/api/v1/health', (_req, res) => {
    res.json({ status: 'ok', service: 'tripsphere-api', timestamp: new Date().toISOString() });
  });

  app.get('/api/v1/ready', async (req, res) => {
    try {
      await rawQuery('SELECT 1');
      res.json({
        requestId: req.requestId,
        status: 'ready',
        database: env.databaseUrl ? 'postgres' : 'pglite',
      });
    } catch {
      res.status(503).json({
        requestId: req.requestId,
        status: 'not_ready',
      });
    }
  });

  app.get('/api/v1/metrics', (req, res) => {
    res.json({
      requestId: req.requestId,
      metrics: appMetrics,
    });
  });

  app.get('/api/v1/docs/openapi.json', (_req, res) => {
    const specPath = resolveOpenApiPath();
    if (!specPath) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'OpenAPI spec not found' } });
    }
    const parsed = YAML.parse(fs.readFileSync(specPath, 'utf8'));
    res.json(parsed);
  });

  app.get('/api/v1/docs', (_req, res) => {
    res.type('html').send(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>TripSphere API Documentation</title>
    <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
  </head>
  <body>
    <div id="swagger-ui"></div>
    <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
    <script>
      window.ui = SwaggerUIBundle({ url: '/api/v1/docs/openapi.json', dom_id: '#swagger-ui' });
    </script>
  </body>
</html>`);
  });

  app.use('/api/v1/auth', authLimiter, authRouter);
  app.use('/api/v1', catalogRouter);
  app.use('/api/v1', bookingsRouter);
  app.use('/api/v1/host', hostRouter);
  app.use('/api/v1', supportRouter);
  app.use('/api/v1', adminRouter);

  app.use((req, res) => {
    res.status(404).json({
      requestId: req.requestId,
      error: { code: 'NOT_FOUND', message: `Route ${req.method} ${req.path} not found` },
    });
  });

  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      return res.status(err.statusCode).json({
        requestId: req.requestId,
        error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) },
      });
    }
    logger.error({ err, requestId: req.requestId }, 'Unhandled error');
    return res.status(500).json({
      requestId: req.requestId,
      error: { code: 'INTERNAL_ERROR', message: 'An unexpected server error occurred' },
    });
  });

  return app;
}
