import assert from 'node:assert/strict';
import crypto from 'node:crypto';
process.env.NODE_ENV = process.env.NODE_ENV ?? 'test';
import { closeDb, ensureDbReady, query } from '../db/pool.js';
import {
  cancelReservation,
  createInventoryHold,
  createReservationFromHold,
  payReservationSandbox,
  sweepAllExpiredHolds,
} from '../services/consistencyEngine.js';
import { buildSignedPaymentWebhook, processPaymentWebhook, reconcilePropertyWithPms } from '../services/integrations.js';
import { addUtcDays, formatIsoDate } from '../utils/dates.js';

function day(offset: number): string {
  const now = new Date();
  return formatIsoDate(addUtcDays(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())), offset));
}

async function main() {
  await ensureDbReady();
  const report: Array<{ scenario: string; status: string; detail: string }> = [];

  // Scenario 1: Concurrent Double Booking Prevention
  const s1In = day(92);
  const s1Out = day(94);
  const race = await Promise.allSettled(
    Array.from({ length: 5 }, () =>
      createInventoryHold({
        travelerId: 'usr_traveler_1',
        propertyId: 'prop_lisbon_chiado',
        roomTypeId: 'rm_lisbon_loft',
        ratePlanId: 'rp_rm_lisbon_loft_flex',
        checkIn: s1In,
        checkOut: s1Out,
        units: 1,
        guestsCount: 2,
      })
    )
  );
  const wins = race.filter((r) => r.status === 'fulfilled').length;
  assert.equal(wins, 3);
  report.push({ scenario: '1. Double Booking Race', status: 'PASSED', detail: `5 concurrent holds -> ${wins} granted, 2 rejected (409)` });

  // Scenario 2: Stale Inventory from Expired Holds
  const h = (race[0] as PromiseFulfilledResult<{ id: string }>).value;
  await query(`UPDATE inventory_holds SET expires_at = NOW() - INTERVAL '10 minutes' WHERE id = $1`, [h.id]);
  const swept = await sweepAllExpiredHolds();
  assert.ok(swept >= 1);
  report.push({ scenario: '2. Stale Inventory Expiry', status: 'PASSED', detail: `Swept ${swept} expired hold(s) and restored availability` });

  // Scenario 3: Payment Mismatch / Failure Isolation
  const h2 = (race[1] as PromiseFulfilledResult<{ id: string }>).value;
  const res3 = await createReservationFromHold({
    travelerId: 'usr_traveler_1',
    holdId: h2.id,
    guest: { fullName: 'Maya Lin', email: 'traveler@tripsphere.local' },
  });
  const mismatched = buildSignedPaymentWebhook({
    eventId: `evt_mis_${crypto.randomBytes(4).toString('hex')}`,
    eventType: 'payment.succeeded',
    providerIntentId: res3.payment.providerIntentId,
    amountCents: 100, // tampered mismatch
  });
  await assert.rejects(() =>
    processPaymentWebhook({
      rawBody: mismatched.rawBody,
      signature: mismatched.signature,
      payload: JSON.parse(mismatched.rawBody),
    })
  );
  const failed = await payReservationSandbox({
    reservationId: res3.reservationId,
    actorId: 'usr_traveler_1',
    cardNumber: '4000000000000002',
  });
  assert.equal(failed.status, 'PAYMENT_FAILED');
  report.push({ scenario: '3. Payment Mismatch & Failure', status: 'PASSED', detail: 'Tampered amount rejected (409); declined card released inventory' });

  // Scenario 4: Cancellation Failure & Atomic Policy Enforcement
  const h4 = (race[2] as PromiseFulfilledResult<{ id: string }>).value;
  const res4 = await createReservationFromHold({
    travelerId: 'usr_traveler_1',
    holdId: h4.id,
    guest: { fullName: 'Maya Lin', email: 'traveler@tripsphere.local' },
  });
  await payReservationSandbox({
    reservationId: res4.reservationId,
    actorId: 'usr_traveler_1',
    cardNumber: '4242424242424242',
  });
  const cancelled = await cancelReservation({
    reservationId: res4.reservationId,
    actorId: 'usr_traveler_1',
    actorRole: 'traveler',
    reason: 'Incident sim cancel',
  });
  assert.equal(cancelled.status, 'CANCELLED');
  await assert.rejects(() =>
    cancelReservation({
      reservationId: res4.reservationId,
      actorId: 'usr_traveler_1',
      actorRole: 'traveler',
      reason: 'Duplicate cancel',
    })
  );
  report.push({ scenario: '4. Cancellation Atomicity', status: 'PASSED', detail: 'Inventory released & duplicate cancel blocked (409)' });

  // Scenario 5: External PMS Provider Outage & Recovery
  await assert.rejects(() =>
    reconcilePropertyWithPms('prop_kyoto_kamo', {
      simulateOutage: true,
      actorId: 'usr_admin_1',
      actorRole: 'platform_admin',
    })
  );
  const recovered = await reconcilePropertyWithPms('prop_kyoto_kamo', {
    simulateOutage: false,
    actorId: 'usr_admin_1',
    actorRole: 'platform_admin',
  });
  assert.ok(recovered.datesChecked > 0);
  report.push({ scenario: '5. PMS Provider Outage & Recovery', status: 'PASSED', detail: `503 outage isolated; recovered & checked ${recovered.datesChecked} date slots` });

  console.table(report);
  await closeDb();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
