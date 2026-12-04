import assert from 'node:assert/strict';
process.env.NODE_ENV = process.env.NODE_ENV ?? 'test';
import { closeDb, ensureDbReady, query } from '../db/pool.js';
import {
  createInventoryHold,
  createReservationFromHold,
  payReservationSandbox,
  sweepAllExpiredHolds,
} from '../services/consistencyEngine.js';
import { addUtcDays, formatIsoDate } from '../utils/dates.js';

function day(offset: number): string {
  const now = new Date();
  return formatIsoDate(addUtcDays(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())), offset));
}

async function main() {
  await ensureDbReady();
  const checkIn = day(85);
  const checkOut = day(87);

  // 1. Overlapping concurrency test: 6 parallel attempts on 3-unit room -> max 3 succeed
  const results = await Promise.allSettled(
    Array.from({ length: 6 }, (_, i) =>
      createInventoryHold({
        travelerId: i % 2 === 0 ? 'usr_traveler_1' : 'usr_traveler_2',
        propertyId: 'prop_kyoto_higashiyama',
        roomTypeId: 'rm_higa_family',
        ratePlanId: 'rp_rm_higa_family_flex',
        checkIn,
        checkOut,
        units: 1,
        guestsCount: 2,
      })
    )
  );
  const succeeded = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(succeeded.length, 3);
  assert.equal(rejected.length, 3);

  // 2. Expire one hold -> inventory released
  const firstHold = (succeeded[0] as PromiseFulfilledResult<{ id: string }>).value;
  await query(`UPDATE inventory_holds SET expires_at = NOW() - INTERVAL '5 minutes' WHERE id = $1`, [firstHold.id]);
  const swept = await sweepAllExpiredHolds();
  assert.ok(swept >= 1);

  // 3. Payment failure -> reservation never CONFIRMED and inventory released
  const secondHold = (succeeded[1] as PromiseFulfilledResult<{ id: string }>).value;
  const booking = await createReservationFromHold({
    travelerId: 'usr_traveler_2',
    holdId: secondHold.id,
    guest: { fullName: 'Liam OConnor', email: 'traveler2@tripsphere.local' },
  });
  const payRes = await payReservationSandbox({
    reservationId: booking.reservationId,
    actorId: 'usr_traveler_2',
    cardNumber: '4000000000000002',
  });
  assert.equal(payRes.status, 'PAYMENT_FAILED');

  const invCheck = await query<{ total_units: number; reserved_units: number; held_units: number }>(
    `SELECT total_units, reserved_units, held_units FROM room_inventory WHERE room_type_id = 'rm_higa_family' AND stay_date = $1::date`,
    [checkIn]
  );
  assert.equal(invCheck.rows[0].reserved_units, 0);
  assert.equal(invCheck.rows[0].held_units, 1);

  console.log('CAPSTONE VERIFIED: zero double-booking, expired holds released, failed payment rolled back.');
  await closeDb();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
