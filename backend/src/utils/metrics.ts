import { metric } from '@vercel/functions';

export const appMetrics = {
  requestsTotal: 0,
  holdsCreated: 0,
  holdsExpired: 0,
  reservationsConfirmed: 0,
  reservationsCancelled: 0,
  paymentsSucceeded: 0,
  paymentsFailed: 0,
  refundsIssued: 0,
  webhookDuplicates: 0,
};

export function recordMetric(name: string, value = 1, attributes?: Record<string, string>): void {
  try {
    metric(name, value, attributes);
  } catch {
    // No-op outside Vercel runtime
  }
}
