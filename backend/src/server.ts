import { createApp } from './app.js';
import { env } from './config/env.js';
import { closeDb, ensureDbReady } from './db/pool.js';
import { logger } from './utils/logger.js';

async function start() {
  await ensureDbReady();
  const app = createApp();
  const server = app.listen(env.port, () => {
    logger.info({ port: env.port }, 'TripSphere API server listening');
  });

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down TripSphere API server gracefully');
    server.close(async () => {
      await closeDb();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 5000).unref();
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

start().catch((err) => {
  logger.error({ err }, 'Failed to start TripSphere server');
  process.exit(1);
});
