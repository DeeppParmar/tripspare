import crypto from 'node:crypto';
import { env } from '../config/env.js';
import type { DbClient } from '../db/pool.js';
import { withTransaction } from '../db/pool.js';
import { newConfirmationCode, newId } from '../utils/crypto.js';
import { enumerateStayNights, normalizeDateValue } from '../utils/dates.js';
import { AppError } from '../utils/errors.js';
import { appMetrics, recordMetric } from '../utils/metrics.js';
import {
  buildSignedPaymentWebhook,
  enqueueNotificationInTx,
  processPaymentWebhook,
  recordAuditLog,
} from './integrations.js';
import { quoteCancellation, quoteStayPrice, type SeasonalRule } from './pricingEngine.js';

/** Atomically expires stale ACTIVE holds and returns their held_units back to room_inventory. */
export async function sweepExpiredHoldsInTx(db: DbClient, roomTypeId?: string): Promise<number> {
  const expiredRes = roomTypeId
    ? await db.query<{ id: string; room_type_id: string; check_in: unknown; check_out: unknown; units: number }>(
        `SELECT id, room_type_id, check_in, check_out, units
         FROM inventory_holds
         WHERE status = 'ACTIVE' AND expires_at <= NOW() AND room_type_id = $1
         ORDER BY id ASC FOR UPDATE`,
        [roomTypeId]
      )
    : await db.query<{ id: string; room_type_id: string; check_in: unknown; check_out: unknown; units: number }>(
        `SELECT id, room_type_id, check_in, check_out, units
         FROM inventory_holds
         WHERE status = 'ACTIVE' AND expires_at <= NOW()
         ORDER BY id ASC FOR UPDATE`
      );

  for (const h of expiredRes.rows) {
    await db.query(`UPDATE inventory_holds SET status = 'EXPIRED', updated_at = NOW() WHERE id = $1`, [h.id]);
    await db.query(
      `UPDATE room_inventory
       SET held_units = GREATEST(0, held_units - $1), updated_at = NOW()
       WHERE room_type_id = $2 AND stay_date >= $3::date AND stay_date < $4::date`,
      [h.units, h.room_type_id, normalizeDateValue(h.check_in), normalizeDateValue(h.check_out)]
    );
  }

  if (expiredRes.rowCount > 0) {
    appMetrics.holdsExpired += expiredRes.rowCount;
    recordMetric('tripsphere.hold.expired', expiredRes.rowCount);
  }
  return expiredRes.rowCount;
}

export async function sweepAllExpiredHolds(): Promise<number> {
  return withTransaction((db) => sweepExpiredHoldsInTx(db));
}

export async function createInventoryHold(params: {
  travelerId: string;
  propertyId: string;
  roomTypeId: string;
  ratePlanId: string;
  checkIn: string;
  checkOut: string;
  units: number;
  guestsCount: number;
  promoCode?: string | null;
  ttlMinutes?: number;
  requestId?: string;
}) {
  const nights = enumerateStayNights(params.checkIn, params.checkOut);
  const ttlMin = params.ttlMinutes ?? env.holdTtlMin;

  return withTransaction(async (db) => {
    const roomRes = await db.query<{
      id: string;
      property_id: string;
      max_guests: number;
      base_rate_cents: number;
      total_units: number;
      is_active: boolean;
    }>('SELECT id, property_id, max_guests, base_rate_cents, total_units, is_active FROM room_types WHERE id = $1', [
      params.roomTypeId,
    ]);
    if (roomRes.rowCount === 0 || !roomRes.rows[0].is_active || roomRes.rows[0].property_id !== params.propertyId) {
      throw new AppError(404, 'ROOM_TYPE_NOT_FOUND', 'Room type does not exist for this property');
    }
    const room = roomRes.rows[0];
    if (params.guestsCount > room.max_guests * params.units) {
      throw new AppError(
        400,
        'MAX_OCCUPANCY_EXCEEDED',
        `Selected room configuration accommodates up to ${room.max_guests * params.units} guests`
      );
    }

    const planRes = await db.query<{
      id: string;
      room_type_id: string;
      discount_bps: number;
      tax_bps: number;
      weekend_multiplier_bps: number;
      seasonal_rules: SeasonalRule[];
      extra_guest_fee_cents: number;
      included_guests: number;
      is_active: boolean;
    }>('SELECT * FROM rate_plans WHERE id = $1', [params.ratePlanId]);
    if (planRes.rowCount === 0 || !planRes.rows[0].is_active || planRes.rows[0].room_type_id !== room.id) {
      throw new AppError(404, 'RATE_PLAN_NOT_FOUND', 'Rate plan does not exist for this room type');
    }
    const plan = planRes.rows[0];

    // Lock date rows in ascending order to prevent deadlocks under concurrent hold attempts
    const invRows = await db.query<{
      stay_date: unknown;
      total_units: number;
      reserved_units: number;
      held_units: number;
    }>(
      `SELECT stay_date, total_units, reserved_units, held_units
       FROM room_inventory
       WHERE room_type_id = $1 AND stay_date >= $2::date AND stay_date < $3::date
       ORDER BY stay_date ASC FOR UPDATE`,
      [room.id, params.checkIn, params.checkOut]
    );

    if (invRows.rowCount < nights.length) {
      throw new AppError(409, 'INVENTORY_NOT_OPEN', 'Inventory calendar is not open for all selected dates');
    }

    // Release expired holds for this room type inside the lock before checking capacity
    const swept = await sweepExpiredHoldsInTx(db, room.id);
    const refreshedInv =
      swept > 0
        ? await db.query<{ stay_date: unknown; total_units: number; reserved_units: number; held_units: number }>(
            `SELECT stay_date, total_units, reserved_units, held_units
             FROM room_inventory
             WHERE room_type_id = $1 AND stay_date >= $2::date AND stay_date < $3::date
             ORDER BY stay_date ASC FOR UPDATE`,
            [room.id, params.checkIn, params.checkOut]
          )
        : invRows;

    for (const row of refreshedInv.rows) {
      const available = row.total_units - row.reserved_units - row.held_units;
      if (available < params.units) {
        throw new AppError(
          409,
          'INSUFFICIENT_INVENTORY',
          `Only ${Math.max(0, available)} unit(s) remaining on ${normalizeDateValue(row.stay_date)}`
        );
      }
    }

    const pricing = await quoteStayPrice(
      {
        checkIn: params.checkIn,
        checkOut: params.checkOut,
        units: params.units,
        guestsCount: params.guestsCount,
        baseRateCents: room.base_rate_cents,
        includedGuests: plan.included_guests,
        extraGuestFeeCents: plan.extra_guest_fee_cents,
        weekendMultiplierBps: plan.weekend_multiplier_bps,
        planDiscountBps: plan.discount_bps,
        taxBps: plan.tax_bps,
        promoCode: params.promoCode,
        seasonalRules: Array.isArray(plan.seasonal_rules) ? plan.seasonal_rules : [],
      },
      params.requestId
    );

    await db.query(
      `UPDATE room_inventory
       SET held_units = held_units + $1, updated_at = NOW()
       WHERE room_type_id = $2 AND stay_date >= $3::date AND stay_date < $4::date`,
      [params.units, room.id, params.checkIn, params.checkOut]
    );

    const holdId = newId('hld');
    const holdToken = `ht_${crypto.randomBytes(12).toString('hex')}`;
    const expiresAt = new Date(Date.now() + ttlMin * 60_000).toISOString();

    await db.query(
      `INSERT INTO inventory_holds (
        id, hold_token, traveler_id, property_id, room_type_id, rate_plan_id,
        check_in, check_out, units, guests_count, quoted_total_cents, currency,
        pricing_snapshot, status, expires_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8::date,$9,$10,$11,$12,$13::jsonb,'ACTIVE',$14::timestamptz)`,
      [
        holdId,
        holdToken,
        params.travelerId,
        params.propertyId,
        room.id,
        plan.id,
        params.checkIn,
        params.checkOut,
        params.units,
        params.guestsCount,
        pricing.total_cents,
        pricing.currency,
        JSON.stringify(pricing),
        expiresAt,
      ]
    );

    await recordAuditLog(db, {
      actorId: params.travelerId,
      actorRole: 'traveler',
      action: 'HOLD_CREATED',
      entityType: 'inventory_hold',
      entityId: holdId,
      requestId: params.requestId,
      metadata: { roomTypeId: room.id, checkIn: params.checkIn, checkOut: params.checkOut, units: params.units },
    });

    appMetrics.holdsCreated += 1;
    recordMetric('tripsphere.hold.created', 1);

    return {
      id: holdId,
      holdToken,
      propertyId: params.propertyId,
      roomTypeId: room.id,
      ratePlanId: plan.id,
      checkIn: params.checkIn,
      checkOut: params.checkOut,
      units: params.units,
      guestsCount: params.guestsCount,
      quotedTotalCents: pricing.total_cents,
      currency: pricing.currency,
      pricing,
      status: 'ACTIVE',
      expiresAt,
    };
  });
}

export async function releaseHold(params: {
  holdId: string;
  actorId: string;
  actorRole: string;
  requestId?: string;
}) {
  return withTransaction(async (db) => {
    const res = await db.query<{
      id: string;
      traveler_id: string;
      room_type_id: string;
      check_in: unknown;
      check_out: unknown;
      units: number;
      status: string;
    }>('SELECT * FROM inventory_holds WHERE id = $1 FOR UPDATE', [params.holdId]);
    if (res.rowCount === 0) throw new AppError(404, 'HOLD_NOT_FOUND', 'Inventory hold not found');
    const hold = res.rows[0];

    if (params.actorRole === 'traveler' && hold.traveler_id !== params.actorId) {
      throw new AppError(403, 'FORBIDDEN', 'You cannot release another traveler hold');
    }
    if (hold.status !== 'ACTIVE') {
      return { id: hold.id, status: hold.status, released: false };
    }

    await db.query(`UPDATE inventory_holds SET status = 'RELEASED', updated_at = NOW() WHERE id = $1`, [hold.id]);
    await db.query(
      `UPDATE room_inventory
       SET held_units = GREATEST(0, held_units - $1), updated_at = NOW()
       WHERE room_type_id = $2 AND stay_date >= $3::date AND stay_date < $4::date`,
      [hold.units, hold.room_type_id, normalizeDateValue(hold.check_in), normalizeDateValue(hold.check_out)]
    );

    await recordAuditLog(db, {
      actorId: params.actorId,
      actorRole: params.actorRole,
      action: 'HOLD_RELEASED',
      entityType: 'inventory_hold',
      entityId: hold.id,
      requestId: params.requestId,
    });

    return { id: hold.id, status: 'RELEASED', released: true };
  });
}

export async function createReservationFromHold(params: {
  travelerId: string;
  holdId: string;
  guest: { fullName: string; email: string; phone?: string };
  specialRequests?: string;
  requestId?: string;
}) {
  const outcome = await withTransaction(async (db) => {
    const holdRes = await db.query<{
      id: string;
      traveler_id: string;
      property_id: string;
      room_type_id: string;
      rate_plan_id: string;
      check_in: unknown;
      check_out: unknown;
      units: number;
      guests_count: number;
      quoted_total_cents: number;
      currency: string;
      pricing_snapshot: Record<string, unknown>;
      status: string;
      expires_at: string;
    }>('SELECT * FROM inventory_holds WHERE id = $1 FOR UPDATE', [params.holdId]);

    if (holdRes.rowCount === 0) throw new AppError(404, 'HOLD_NOT_FOUND', 'Inventory hold not found');
    const hold = holdRes.rows[0];

    if (hold.traveler_id !== params.travelerId) {
      throw new AppError(403, 'FORBIDDEN', 'Hold belongs to a different traveler account');
    }
    if (hold.status !== 'ACTIVE') {
      throw new AppError(409, 'HOLD_NOT_ACTIVE', `Hold cannot be booked in status ${hold.status}`);
    }

    const checkIn = normalizeDateValue(hold.check_in);
    const checkOut = normalizeDateValue(hold.check_out);

    if (new Date(hold.expires_at).getTime() <= Date.now()) {
      await db.query(`UPDATE inventory_holds SET status = 'EXPIRED', updated_at = NOW() WHERE id = $1`, [hold.id]);
      await db.query(
        `UPDATE room_inventory
         SET held_units = GREATEST(0, held_units - $1), updated_at = NOW()
         WHERE room_type_id = $2 AND stay_date >= $3::date AND stay_date < $4::date`,
        [hold.units, hold.room_type_id, checkIn, checkOut]
      );
      appMetrics.holdsExpired += 1;
      return { expired: true as const };
    }

    const propRes = await db.query<{ cancellation_policy: string }>('SELECT cancellation_policy FROM properties WHERE id = $1', [
      hold.property_id,
    ]);
    const policy = propRes.rows[0]?.cancellation_policy ?? 'FLEXIBLE_24H';

    // Lock inventory rows in ascending stay_date order and atomically move held -> reserved
    await db.query(
      `SELECT stay_date FROM room_inventory
       WHERE room_type_id = $1 AND stay_date >= $2::date AND stay_date < $3::date
       ORDER BY stay_date ASC FOR UPDATE`,
      [hold.room_type_id, checkIn, checkOut]
    );

    await db.query(`UPDATE inventory_holds SET status = 'CONSUMED', updated_at = NOW() WHERE id = $1`, [hold.id]);
    await db.query(
      `UPDATE room_inventory
       SET held_units = GREATEST(0, held_units - $1),
           reserved_units = reserved_units + $1,
           updated_at = NOW()
       WHERE room_type_id = $2 AND stay_date >= $3::date AND stay_date < $4::date`,
      [hold.units, hold.room_type_id, checkIn, checkOut]
    );

    const snap = hold.pricing_snapshot as {
      nights?: number;
      subtotal_cents?: number;
      total_discount_cents?: number;
      tax_cents?: number;
      total_cents?: number;
    };
    const nights = Number(snap.nights ?? enumerateStayNights(checkIn, checkOut).length);
    const subtotalCents = Number(snap.subtotal_cents ?? hold.quoted_total_cents);
    const discountCents = Number(snap.total_discount_cents ?? 0);
    const taxCents = Number(snap.tax_cents ?? 0);
    const totalCents = Number(snap.total_cents ?? hold.quoted_total_cents);

    const reservationId = newId('res');
    const confirmationCode = newConfirmationCode();

    await db.query(
      `INSERT INTO reservations (
        id, confirmation_code, hold_id, traveler_id, property_id, room_type_id, rate_plan_id,
        check_in, check_out, nights, units, guests_count, subtotal_cents, discount_cents,
        tax_cents, total_cents, currency, pricing_breakdown, cancellation_policy, status, special_requests
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8::date,$9::date,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb,$19,'PENDING_PAYMENT',$20
      )`,
      [
        reservationId,
        confirmationCode,
        hold.id,
        params.travelerId,
        hold.property_id,
        hold.room_type_id,
        hold.rate_plan_id,
        checkIn,
        checkOut,
        nights,
        hold.units,
        hold.guests_count,
        subtotalCents,
        discountCents,
        taxCents,
        totalCents,
        hold.currency,
        JSON.stringify(hold.pricing_snapshot),
        policy,
        params.specialRequests?.trim() || null,
      ]
    );

    await db.query(
      `INSERT INTO reservation_guests (id, reservation_id, full_name, email, phone, is_primary)
       VALUES ($1,$2,$3,$4,$5,TRUE)`,
      [newId('gst'), reservationId, params.guest.fullName.trim(), params.guest.email.trim(), params.guest.phone?.trim() || null]
    );

    const paymentId = newId('pay');
    const providerIntentId = `pi_${crypto.randomBytes(8).toString('hex')}`;
    await db.query(
      `INSERT INTO payments (id, reservation_id, provider, provider_intent_id, amount_cents, currency, status)
       VALUES ($1,$2,'tripsphere_sandbox',$3,$4,$5,'REQUIRES_PAYMENT')`,
      [paymentId, reservationId, providerIntentId, totalCents, hold.currency]
    );

    await recordAuditLog(db, {
      actorId: params.travelerId,
      actorRole: 'traveler',
      action: 'RESERVATION_CREATED_PENDING_PAYMENT',
      entityType: 'reservation',
      entityId: reservationId,
      requestId: params.requestId,
      metadata: { confirmationCode, totalCents },
    });

    return {
      expired: false as const,
      data: {
        reservationId,
        confirmationCode,
        status: 'PENDING_PAYMENT',
        totalCents,
        currency: hold.currency,
        payment: {
          id: paymentId,
          providerIntentId,
          amountCents: totalCents,
          status: 'REQUIRES_PAYMENT',
        },
      },
    };
  });

  if (outcome.expired) {
    throw new AppError(409, 'HOLD_EXPIRED', 'Your inventory hold expired and rooms were released. Please re-check availability.');
  }
  return outcome.data;
}

export async function payReservationSandbox(params: {
  reservationId: string;
  actorId: string;
  cardNumber: string;
  forceFail?: boolean;
  requestId?: string;
}) {
  const digits = params.cardNumber.replace(/\D/g, '');
  if (digits.length < 12) {
    throw new AppError(400, 'INVALID_CARD', 'Card number must have at least 12 digits in sandbox');
  }
  const last4 = digits.slice(-4);
  const shouldFail = Boolean(params.forceFail) || last4 === '0002' || last4 === '0000';

  const row = await withTransaction(async (db) => {
    const res = await db.query<{ id: string; traveler_id: string; status: string; total_cents: number }>(
      'SELECT id, traveler_id, status, total_cents FROM reservations WHERE id = $1',
      [params.reservationId]
    );
    if (res.rowCount === 0) throw new AppError(404, 'RESERVATION_NOT_FOUND', 'Reservation not found');
    if (res.rows[0].traveler_id !== params.actorId) {
      throw new AppError(403, 'FORBIDDEN', 'Only the booking traveler can pay for this reservation');
    }
    if (res.rows[0].status === 'CONFIRMED') {
      throw new AppError(409, 'ALREADY_PAID', 'Reservation is already confirmed and paid');
    }
    if (res.rows[0].status !== 'PENDING_PAYMENT') {
      throw new AppError(409, 'INVALID_BOOKING_STATE', `Cannot pay reservation in status ${res.rows[0].status}`);
    }

    const payRes = await db.query<{ provider_intent_id: string; amount_cents: number }>(
      'SELECT provider_intent_id, amount_cents FROM payments WHERE reservation_id = $1 ORDER BY created_at DESC LIMIT 1',
      [params.reservationId]
    );
    if (payRes.rowCount === 0) throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment intent missing');
    return payRes.rows[0];
  });

  const payload = {
    eventId: `evt_${crypto.randomBytes(8).toString('hex')}`,
    eventType: (shouldFail ? 'payment.failed' : 'payment.succeeded') as 'payment.succeeded' | 'payment.failed',
    providerIntentId: row.provider_intent_id,
    amountCents: row.amount_cents,
    cardLast4: last4,
    failureReason: shouldFail ? `Card ending in ${last4} declined by sandbox issuer` : undefined,
  };
  const signed = buildSignedPaymentWebhook(payload);
  return processPaymentWebhook({
    rawBody: signed.rawBody,
    signature: signed.signature,
    payload,
    requestId: params.requestId,
  });
}

export async function cancelReservation(params: {
  reservationId: string;
  actorId: string;
  actorRole: 'traveler' | 'support_agent' | 'platform_admin';
  reason: string;
  supportOverrideFullRefund?: boolean;
  requestId?: string;
}) {
  return withTransaction(async (db) => {
    const res = await db.query<{
      id: string;
      confirmation_code: string;
      traveler_id: string;
      property_id: string;
      room_type_id: string;
      rate_plan_id: string;
      check_in: unknown;
      check_out: unknown;
      nights: number;
      units: number;
      total_cents: number;
      currency: string;
      cancellation_policy: 'FLEXIBLE_24H' | 'MODERATE_72H' | 'STRICT_NON_REFUNDABLE';
      pricing_breakdown: { nightly_breakdown?: Array<{ night_total_cents: number }> };
      status: string;
    }>('SELECT * FROM reservations WHERE id = $1 FOR UPDATE', [params.reservationId]);

    if (res.rowCount === 0) throw new AppError(404, 'RESERVATION_NOT_FOUND', 'Reservation not found');
    const booking = res.rows[0];

    if (params.actorRole === 'traveler' && booking.traveler_id !== params.actorId) {
      throw new AppError(403, 'FORBIDDEN', 'You can only cancel your own reservations');
    }
    if (params.supportOverrideFullRefund && params.actorRole === 'traveler') {
      throw new AppError(403, 'FORBIDDEN', 'Only support agents or administrators may issue a policy override refund');
    }
    if (booking.status === 'CANCELLED') {
      throw new AppError(409, 'ALREADY_CANCELLED', 'Reservation is already cancelled');
    }
    if (!['CONFIRMED', 'PENDING_PAYMENT'].includes(booking.status)) {
      throw new AppError(409, 'CANNOT_CANCEL', `Cannot cancel reservation in status ${booking.status}`);
    }

    const propRes = await db.query<{ check_in_time: string; timezone: string }>(
      'SELECT check_in_time, timezone FROM properties WHERE id = $1',
      [booking.property_id]
    );
    const planRes = await db.query<{ refundable: boolean; tax_bps: number }>(
      'SELECT refundable, tax_bps FROM rate_plans WHERE id = $1',
      [booking.rate_plan_id]
    );

    const payRes = await db.query<{ id: string; amount_cents: number; status: string }>(
      `SELECT id, amount_cents, status FROM payments WHERE reservation_id = $1 ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
      [booking.id]
    );
    const payment = payRes.rows[0];
    const paidCents = payment?.status === 'SUCCEEDED' ? payment.amount_cents : 0;

    const firstNightNet =
      booking.pricing_breakdown?.nightly_breakdown?.[0]?.night_total_cents ??
      Math.round(booking.total_cents / Math.max(1, booking.nights));
    const firstNightGross = Math.round(firstNightNet * (1 + (planRes.rows[0]?.tax_bps ?? 1200) / 10000));

    const cancelQuote = await quoteCancellation(
      {
        policy: booking.cancellation_policy,
        checkIn: normalizeDateValue(booking.check_in),
        checkInTime: propRes.rows[0]?.check_in_time ?? '15:00',
        propertyTimezone: propRes.rows[0]?.timezone ?? 'UTC',
        cancelledAtIso: new Date().toISOString(),
        totalPaidCents: paidCents,
        firstNightGrossCents: firstNightGross,
        refundableRatePlan: planRes.rows[0]?.refundable ?? true,
        supportOverrideFullRefund: params.supportOverrideFullRefund,
      },
      params.requestId
    );

    const checkIn = normalizeDateValue(booking.check_in);
    const checkOut = normalizeDateValue(booking.check_out);

    // Release reserved inventory back atomically
    await db.query(
      `UPDATE room_inventory
       SET reserved_units = GREATEST(0, reserved_units - $1), updated_at = NOW()
       WHERE room_type_id = $2 AND stay_date >= $3::date AND stay_date < $4::date`,
      [booking.units, booking.room_type_id, checkIn, checkOut]
    );

    await db.query(
      `UPDATE reservations
       SET status = 'CANCELLED',
           cancelled_at = NOW(),
           cancellation_reason = $2,
           cancellation_fee_cents = $3,
           updated_at = NOW()
       WHERE id = $1`,
      [booking.id, params.reason.trim(), cancelQuote.cancellation_fee_cents]
    );

    let refundRecord: { id: string; amountCents: number; status: string } | null = null;
    if (payment && paidCents > 0 && cancelQuote.refund_amount_cents > 0) {
      const refundId = newId('ref');
      await db.query(
        `INSERT INTO refunds (
          id, reservation_id, payment_id, amount_cents, currency, reason, status,
          initiated_by, provider_refund_id, completed_at
        ) VALUES ($1,$2,$3,$4,$5,$6,'SUCCEEDED',$7,$8,NOW())`,
        [
          refundId,
          booking.id,
          payment.id,
          cancelQuote.refund_amount_cents,
          booking.currency,
          `${cancelQuote.tier_applied}: ${params.reason.trim()}`,
          params.actorId,
          `re_${crypto.randomBytes(8).toString('hex')}`,
        ]
      );
      refundRecord = { id: refundId, amountCents: cancelQuote.refund_amount_cents, status: 'SUCCEEDED' };
      appMetrics.refundsIssued += 1;
      recordMetric('tripsphere.refund.issued', 1);
    }

    appMetrics.reservationsCancelled += 1;
    recordMetric('tripsphere.booking.cancelled', 1);

    await enqueueNotificationInTx(db, {
      userId: booking.traveler_id,
      reservationId: booking.id,
      eventType: refundRecord ? 'REFUND_SUCCEEDED' : 'BOOKING_CANCELLED',
      title: `Cancelled: ${booking.confirmation_code}`,
      message: refundRecord
        ? `Reservation ${booking.confirmation_code} cancelled. Refund of $${(refundRecord.amountCents / 100).toFixed(2)} processed.`
        : `Reservation ${booking.confirmation_code} cancelled under policy ${cancelQuote.tier_applied}.`,
    });

    await recordAuditLog(db, {
      actorId: params.actorId,
      actorRole: params.actorRole,
      action: 'RESERVATION_CANCELLED',
      entityType: 'reservation',
      entityId: booking.id,
      requestId: params.requestId,
      metadata: {
        tierApplied: cancelQuote.tier_applied,
        feeCents: cancelQuote.cancellation_fee_cents,
        refundCents: cancelQuote.refund_amount_cents,
      },
    });

    return {
      reservationId: booking.id,
      confirmationCode: booking.confirmation_code,
      status: 'CANCELLED',
      policyQuote: cancelQuote,
      refund: refundRecord,
    };
  });
}
