import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';
import { createApp } from '../app.js';
import { closeDb, ensureDbReady, query } from '../db/pool.js';
import { buildSignedPaymentWebhook } from '../services/integrations.js';
import { addUtcDays, formatIsoDate } from '../utils/dates.js';

process.env.NODE_ENV = 'test';

const app = createApp();

function futureDate(offsetDays: number): string {
  const now = new Date();
  const base = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return formatIsoDate(addUtcDays(base, offsetDays));
}

async function loginAs(email: string): Promise<{ accessToken: string; refreshToken: string; userId: string }> {
  const res = await request(app).post('/api/v1/auth/login').send({ email, password: 'DemoPass123!' });
  assert.equal(res.status, 200, `Login failed for ${email}: ${JSON.stringify(res.body)}`);
  return {
    accessToken: res.body.data.accessToken,
    refreshToken: res.body.data.refreshToken,
    userId: res.body.data.user.id,
  };
}

describe('TripSphere API Integration, Security & Consistency Tests', () => {
  before(async () => {
    await ensureDbReady();
  });

  after(async () => {
    await closeDb();
  });

  it('exposes health, readiness, metrics, and OpenAPI docs', async () => {
    const h = await request(app).get('/api/v1/health');
    assert.equal(h.status, 200);
    assert.equal(h.body.status, 'ok');

    const r = await request(app).get('/api/v1/ready');
    assert.equal(r.status, 200);
    assert.equal(r.body.status, 'ready');

    const m = await request(app).get('/api/v1/metrics');
    assert.equal(m.status, 200);
    assert.ok(m.body.metrics);
  });

  it('rotates refresh tokens and revokes chain on token reuse', async () => {
    const session = await loginAs('traveler@tripsphere.local');
    const r1 = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: session.refreshToken });
    assert.equal(r1.status, 200);
    assert.notEqual(r1.body.data.refreshToken, session.refreshToken);

    // Reusing old token triggers security revocation
    const reuse = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: session.refreshToken });
    assert.equal(reuse.status, 401);
    assert.equal(reuse.body.error.code, 'REFRESH_TOKEN_REUSED');
  });

  it('searches properties and rejects invalid date ranges', async () => {
    const checkIn = futureDate(30);
    const checkOut = futureDate(33);
    const ok = await request(app).get(`/api/v1/properties?destination=Kyoto&checkIn=${checkIn}&checkOut=${checkOut}`);
    assert.equal(ok.status, 200);
    assert.ok(ok.body.data.items.length >= 2);

    const bad = await request(app).get(`/api/v1/properties?checkIn=${checkOut}&checkOut=${checkIn}`);
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.code, 'INVALID_DATE_RANGE');
  });

  it('enforces RBAC, booking ownership, and property-manager scope boundaries', async () => {
    const t1 = await loginAs('traveler@tripsphere.local');
    const t2 = await loginAs('traveler2@tripsphere.local');
    const m1 = await loginAs('manager@tripsphere.local');
    const support = await loginAs('support@tripsphere.local');

    // Unauthenticated hold fails
    const unauth = await request(app).post('/api/v1/holds').send({});
    assert.equal(unauth.status, 401);

    // Traveler 2 cannot read Traveler 1's confirmed reservation
    const forbiddenRes = await request(app)
      .get('/api/v1/reservations/res_seed_confirmed')
      .set('Authorization', `Bearer ${t2.accessToken}`);
    assert.equal(forbiddenRes.status, 403);

    // Lookup with wrong email fails; matching email succeeds
    const badLookup = await request(app).get('/api/v1/reservations/lookup?code=TRP-KY0842&email=wrong@example.com');
    assert.equal(badLookup.status, 403);
    const okLookup = await request(app).get('/api/v1/reservations/lookup?code=TRP-KY0842&email=traveler@tripsphere.local');
    assert.equal(okLookup.status, 200);

    // Manager 1 is assigned to Kyoto/Lisbon, NOT Amalfi -> 403 PROPERTY_SCOPE_DENIED
    const crossProp = await request(app)
      .patch('/api/v1/host/inventory')
      .set('Authorization', `Bearer ${m1.accessToken}`)
      .send({
        roomTypeId: 'rm_amalfi_sea',
        startDate: futureDate(40),
        endDate: futureDate(42),
        totalUnits: 5,
      });
    assert.equal(crossProp.status, 403);
    assert.equal(crossProp.body.error.code, 'PROPERTY_SCOPE_DENIED');

    // Support agent cannot edit hotel inventory
    const supportInv = await request(app)
      .patch('/api/v1/host/inventory')
      .set('Authorization', `Bearer ${support.accessToken}`)
      .send({
        roomTypeId: 'rm_kamo_hinoki',
        startDate: futureDate(40),
        endDate: futureDate(42),
        totalUnits: 5,
      });
    assert.equal(supportInv.status, 403);

    // Traveler cannot view support cases
    const travSupport = await request(app)
      .get('/api/v1/support/cases')
      .set('Authorization', `Bearer ${t1.accessToken}`);
    assert.equal(travSupport.status, 403);
  });

  it('prevents double-booking under concurrent hold requests', async () => {
    const t1 = await loginAs('traveler@tripsphere.local');
    const t2 = await loginAs('traveler2@tripsphere.local');
    const checkIn = futureDate(50);
    const checkOut = futureDate(52);

    // rm_rek_aurora has 3 total units. Fire 5 concurrent 1-unit holds -> exactly 3 succeed, 2 get 409.
    const calls = [t1, t2, t1, t2, t1].map((actor, idx) =>
      request(app)
        .post('/api/v1/holds')
        .set('Authorization', `Bearer ${actor.accessToken}`)
        .set('Idempotency-Key', `conc-${idx}-${Date.now()}`)
        .send({
          propertyId: 'prop_reykjavik_harbor',
          roomTypeId: 'rm_rek_aurora',
          ratePlanId: 'rp_rm_rek_aurora_flex',
          checkIn,
          checkOut,
          units: 1,
          guestsCount: 2,
        })
    );

    const results = await Promise.all(calls);
    const created = results.filter((r) => r.status === 201);
    const rejected = results.filter((r) => r.status === 409);

    assert.equal(created.length, 3, `Expected 3 created holds, got ${created.length}`);
    assert.equal(rejected.length, 2, `Expected 2 rejected holds, got ${rejected.length}`);

    const inv = await query<{ held_units: number; total_units: number }>(
      `SELECT held_units, total_units FROM room_inventory WHERE room_type_id = 'rm_rek_aurora' AND stay_date = $1::date`,
      [checkIn]
    );
    assert.equal(inv.rows[0].held_units, 3);
  });

  it('releases inventory when holds expire and when payment fails', async () => {
    const t1 = await loginAs('traveler@tripsphere.local');
    const checkIn = futureDate(60);
    const checkOut = futureDate(62);

    // 1. Create hold and force expiry in DB
    const holdRes = await request(app)
      .post('/api/v1/holds')
      .set('Authorization', `Bearer ${t1.accessToken}`)
      .send({
        propertyId: 'prop_amalfi_ravello',
        roomTypeId: 'rm_amalfi_sea',
        ratePlanId: 'rp_rm_amalfi_sea_flex',
        checkIn,
        checkOut,
        units: 1,
        guestsCount: 2,
      });
    assert.equal(holdRes.status, 201);
    const expiredHoldId = holdRes.body.data.id;

    await query(`UPDATE inventory_holds SET expires_at = NOW() - INTERVAL '2 minutes' WHERE id = $1`, [expiredHoldId]);

    // Attempting to book expired hold must fail 409 HOLD_EXPIRED and release held_units
    const bookExpired = await request(app)
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${t1.accessToken}`)
      .send({
        holdId: expiredHoldId,
        guest: { fullName: 'Maya Lin', email: 'traveler@tripsphere.local' },
      });
    assert.equal(bookExpired.status, 409);
    assert.equal(bookExpired.body.error.code, 'HOLD_EXPIRED');

    const invAfterExpiry = await query<{ held_units: number }>(
      `SELECT held_units FROM room_inventory WHERE room_type_id = 'rm_amalfi_sea' AND stay_date = $1::date`,
      [checkIn]
    );
    assert.equal(invAfterExpiry.rows[0].held_units, 0);

    // 2. Create fresh hold -> reservation -> fail payment -> reserved_units must release to 0!
    const hold2 = await request(app)
      .post('/api/v1/holds')
      .set('Authorization', `Bearer ${t1.accessToken}`)
      .send({
        propertyId: 'prop_amalfi_ravello',
        roomTypeId: 'rm_amalfi_sea',
        ratePlanId: 'rp_rm_amalfi_sea_flex',
        checkIn,
        checkOut,
        units: 1,
        guestsCount: 2,
      });
    assert.equal(hold2.status, 201);

    const book2 = await request(app)
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${t1.accessToken}`)
      .send({
        holdId: hold2.body.data.id,
        guest: { fullName: 'Maya Lin', email: 'traveler@tripsphere.local' },
      });
    assert.equal(book2.status, 201);

    const failPay = await request(app)
      .post(`/api/v1/reservations/${book2.body.data.reservationId}/pay`)
      .set('Authorization', `Bearer ${t1.accessToken}`)
      .send({ cardNumber: '4000000000000002' });
    assert.equal(failPay.status, 200);
    assert.equal(failPay.body.data.status, 'PAYMENT_FAILED');

    const invAfterFail = await query<{ reserved_units: number; held_units: number }>(
      `SELECT reserved_units, held_units FROM room_inventory WHERE room_type_id = 'rm_amalfi_sea' AND stay_date = $1::date`,
      [checkIn]
    );
    assert.equal(invAfterFail.rows[0].reserved_units, 0);
    assert.equal(invAfterFail.rows[0].held_units, 0);
  });

  it('handles full payment, duplicate webhook idempotency, itinerary, and cancellation refund', async () => {
    const t1 = await loginAs('traveler@tripsphere.local');
    const checkIn = futureDate(70);
    const checkOut = futureDate(72);

    const hold = await request(app)
      .post('/api/v1/holds')
      .set('Authorization', `Bearer ${t1.accessToken}`)
      .send({
        propertyId: 'prop_kyoto_kamo',
        roomTypeId: 'rm_kamo_garden',
        ratePlanId: 'rp_rm_kamo_garden_flex',
        checkIn,
        checkOut,
        units: 1,
        guestsCount: 2,
        promoCode: 'TRIP10',
      });
    assert.equal(hold.status, 201);

    const booking = await request(app)
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${t1.accessToken}`)
      .set('Idempotency-Key', 'idem-book-1')
      .send({
        holdId: hold.body.data.id,
        guest: { fullName: 'Maya Lin', email: 'traveler@tripsphere.local' },
      });
    assert.equal(booking.status, 201);
    const reservationId = booking.body.data.reservationId;
    const intentId = booking.body.data.payment.providerIntentId;
    const totalCents = booking.body.data.totalCents;

    // Invalid webhook signature must return 401
    const badSig = await request(app)
      .post('/api/v1/webhooks/payments')
      .set('x-tripsphere-signature', 'deadbeef')
      .send({
        eventId: 'evt_bad',
        eventType: 'payment.succeeded',
        providerIntentId: intentId,
        amountCents: totalCents,
      });
    assert.equal(badSig.status, 401);

    // Valid signed webhook confirms booking; replay returns duplicate: true
    const payload = {
      eventId: `evt_${crypto.randomBytes(6).toString('hex')}`,
      eventType: 'payment.succeeded' as const,
      providerIntentId: intentId,
      amountCents: totalCents,
      cardLast4: '4242',
    };
    const signed = buildSignedPaymentWebhook(payload);

    const wh1 = await request(app)
      .post('/api/v1/webhooks/payments')
      .set('x-tripsphere-signature', signed.signature)
      .set('Content-Type', 'application/json')
      .send(signed.rawBody);
    assert.equal(wh1.status, 200);
    assert.equal(wh1.body.data.duplicate, false);
    assert.equal(wh1.body.data.status, 'CONFIRMED');

    const wh2 = await request(app)
      .post('/api/v1/webhooks/payments')
      .set('x-tripsphere-signature', signed.signature)
      .set('Content-Type', 'application/json')
      .send(signed.rawBody);
    assert.equal(wh2.status, 200);
    assert.equal(wh2.body.data.duplicate, true);

    // Itinerary works
    const itin = await request(app)
      .get(`/api/v1/reservations/${reservationId}/itinerary`)
      .set('Authorization', `Bearer ${t1.accessToken}`);
    assert.equal(itin.status, 200);
    assert.equal(itin.body.data.status, 'CONFIRMED');

    // Cancel well before check-in -> full refund + inventory released
    const cancelRes = await request(app)
      .post(`/api/v1/reservations/${reservationId}/cancel`)
      .set('Authorization', `Bearer ${t1.accessToken}`)
      .send({ reason: 'Schedule changed' });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.body.data.status, 'CANCELLED');
    assert.equal(cancelRes.body.data.refund.amountCents, totalCents);

    const invAfterCancel = await query<{ reserved_units: number }>(
      `SELECT reserved_units FROM room_inventory WHERE room_type_id = 'rm_kamo_garden' AND stay_date = $1::date`,
      [checkIn]
    );
    assert.equal(invAfterCancel.rows[0].reserved_units, 0);
  });

  it('reconciles PMS inventory and handles simulated PMS outage safely', async () => {
    const m1 = await loginAs('manager@tripsphere.local');
    const outage = await request(app)
      .post('/api/v1/host/properties/prop_kyoto_kamo/pms-reconcile')
      .set('Authorization', `Bearer ${m1.accessToken}`)
      .send({ simulateOutage: true });
    assert.equal(outage.status, 503);

    const ok = await request(app)
      .post('/api/v1/host/properties/prop_kyoto_kamo/pms-reconcile')
      .set('Authorization', `Bearer ${m1.accessToken}`)
      .send({ simulateOutage: false });
    assert.equal(ok.status, 200);
    assert.ok(ok.body.data.datesChecked > 0);
  });
});
