import { closeDb, ensureDbReady } from './db/pool.js';
import { sweepAllExpiredHolds } from './services/consistencyEngine.js';
import { logger } from './utils/logger.js';

async function runWorker() {
  await ensureDbReady();
  logger.info('TripSphere hold-expiry background worker started');

  let stopping = false;
  const tick = async () => {
    if (stopping) return;
    try {
      const swept = await sweepAllExpiredHolds();
      if (swept > 0) {
        logger.info({ swept }, 'Expired inventory holds released');
      }
    } catch (err) {
      logger.error({ err }, 'Hold sweep tick failed');
    }
  };

  await tick();
  const timer = setInterval(() => void tick(), 30_000);

  const stop = async () => {
    stopping = true;
    clearInterval(timer);
    await closeDb();
    process.exit(0);
  };
  process.on('SIGTERM', () => void stop());
  process.on('SIGINT', () => void stop());
}

runWorker().catch((err) => {
  logger.error({ err }, 'Worker crashed');
  process.exit(1);
});
