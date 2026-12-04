import { env } from '../config/env.js';
import type { DbClient } from '../db/pool.js';
import { query, withTransaction } from '../db/pool.js';
import { newId, signHmacHex, verifyHmacHex } from '../utils/crypto.js';
import { AppError } from '../utils/errors.js';
import { appMetrics, recordMetric } from '../utils/metrics.js';
import { addUtcDays, formatIsoDate, normalizeDateValue } from '../utils/dates.js';

export const DESTINATION_CENTERS: Record<string, { lat: number; lng: number; country: string }> = {
  kyoto: { lat: 35.0116, lng: 135.7681, country: 'Japan' },
  lisbon: { lat: 38.7223, lng: -9.1393, country: 'Portugal' },
  'amalfi coast': { lat: 40.634, lng: 14.6027, country: 'Italy' },
  reykjavik: { lat: 64.1466, lng: -21.9426, country: 'Iceland' },
};

export async function geocodeDestination(
  destination: string
): Promise<{ lat: number; lng: number; source: 'registry' | 'nominatim' } | null> {
  const key = destination.trim().toLowerCase();
  const known = DESTINATION_CENTERS[key];
  if (known) return { lat: known.lat, lng: known.lng, source: 'registry' };

  if (!env.geocoderBaseUrl || env.nodeEnv === 'test') return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  try {
    const url = `${env.geocoderBaseUrl.replace(/\/$/, '')}/search?format=json&limit=1&q=${encodeURIComponent(destination)}`;
    const resp = await fetch(url, {
      headers: { 'user-agent': 'TripSphere/1.0 (educational-project)' },
      signal: controller.signal,
    });
    if (!resp.ok) return null;
    const items = (await resp.json()) as Array<{ lat: string; lon: string }>;
    if (items[0]) {
      return { lat: Number(items[0].lat), lng: Number(items[0].lon), source: 'nominatim' };
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function enqueueNotificationInTx(
  db: DbClient,
  params: {
    userId: string;
    reservationId?: string | null;
    eventType: string;
    title: string;
    message: string;
  }
): Promise<void> {
  await db.query(
    `INSERT INTO notifications (id, user_id, reservation_id, channel, event_type, title, message, delivery_status)
     VALUES ($1, $2, $3, 'EMAIL', $4, $5, $6, 'SENT')`,
    [newId('ntf'), params.userId, params.reservationId ?? null, params.eventType, params.title, params.message]
  );
  await db.query(
    `INSERT INTO notifications (id, user_id, reservation_id, channel, event_type, title, message, delivery_status)
     VALUES ($1, $2, $3, 'IN_APP', $4, $5, $6, 'SENT')`,
    [newId('ntf'), params.userId, params.reservationId ?? null, params.eventType, params.title, params.message]
  );
}

export async function recordAuditLog(
  db: DbClient,
  params: {
    actorId?: string | null;
    actorRole?: string | null;
    action: string;
    entityType: string;
    entityId: string;
    requestId?: string | null;
    metadata?: Record<string, unknown>;
  }
): Promise<void> {
  await db.query(
    `INSERT INTO audit_logs (id, actor_id, actor_role, action, entity_type, entity_id, request_id, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
    [
      newId('aud'),
      params.actorId ?? null,
      params.actorRole ?? null,
      params.action,
      params.entityType,
      params.entityId,
      params.requestId ?? null,
      JSON.stringify(params.metadata ?? {}),
    ]
  );
}

export function buildSignedPaymentWebhook(payload: {
  eventId: string;
  eventType: 'payment.succeeded' | 'payment.failed';
  providerIntentId: string;
  amountCents: number;
  cardLast4?: string;
  failureReason?: string;
}): { rawBody: string; signature: string } {
  const rawBody = JSON.stringify(payload);
  const signature = signHmacHex(rawBody, env.paymentWebhookSecret);
  return { rawBody, signature };
}

export async function processPaymentWebhook(params: {
  rawBody: string;
  signature: string;
  payload: {
    eventId: string;
    eventType: 'payment.succeeded' | 'payment.failed';
    providerIntentId: string;
    amountCents: number;
    cardLast4?: string;
    failureReason?: string;
  };
  requestId?: string;
}): Promise<{ duplicate: boolean; status: string; reservationId: string }> {
  if (!verifyHmacHex(params.rawBody, params.signature, env.paymentWebhookSecret)) {
    throw new AppError(401, 'INVALID_WEBHOOK_SIGNATURE', 'Webhook HMAC signature verification failed');
  }

  return withTransaction(async (db) => {
    const dupCheck = await db.query<{ id: string }>(
      `SELECT id FROM webhook_events WHERE provider = 'tripsphere_sandbox' AND event_id = $1`,
      [params.payload.eventId]
    );
    if (dupCheck.rowCount > 0) {
      appMetrics.webhookDuplicates += 1;
      const existingPay = await db.query<{ reservation_id: string; status: string }>(
        'SELECT reservation_id, status FROM payments WHERE provider_intent_id = $1',
        [params.payload.providerIntentId]
      );
      return {
        duplicate: true,
        status: existingPay.rows[0]?.status ?? 'PROCESSED',
        reservationId: existingPay.rows[0]?.reservation_id ?? '',
      };
    }

    await db.query(
      `INSERT INTO webhook_events (id, provider, event_id, event_type, payload)
       VALUES ($1, 'tripsphere_sandbox', $2, $3, $4::jsonb)`,
      [newId('whe'), params.payload.eventId, params.payload.eventType, params.rawBody]
    );

    const payRes = await db.query<{
      id: string;
      reservation_id: string;
      amount_cents: number;
      status: string;
    }>(
      `SELECT id, reservation_id, amount_cents, status FROM payments WHERE provider_intent_id = $1 FOR UPDATE`,
      [params.payload.providerIntentId]
    );
    if (payRes.rowCount === 0) {
      throw new AppError(404, 'PAYMENT_INTENT_NOT_FOUND', 'Payment intent does not exist');
    }
    const payment = payRes.rows[0];
    if (payment.amount_cents !== params.payload.amountCents) {
      throw new AppError(409, 'PAYMENT_AMOUNT_MISMATCH', 'Webhook payment amount does not match reservation total');
    }

    const resRow = await db.query<{
      id: string;
      confirmation_code: string;
      traveler_id: string;
      room_type_id: string;
      check_in: unknown;
      check_out: unknown;
      units: number;
      status: string;
    }>(
      `SELECT id, confirmation_code, traveler_id, room_type_id, check_in, check_out, units, status
       FROM reservations WHERE id = $1 FOR UPDATE`,
      [payment.reservation_id]
    );
    const reservation = resRow.rows[0];

    if (params.payload.eventType === 'payment.succeeded') {
      await db.query(
        `UPDATE payments SET status = 'SUCCEEDED', card_last4 = COALESCE($2, card_last4), paid_at = NOW(), updated_at = NOW()
         WHERE id = $1`,
        [payment.id, params.payload.cardLast4 ?? null]
      );
      if (reservation.status === 'PENDING_PAYMENT') {
        await db.query(`UPDATE reservations SET status = 'CONFIRMED', updated_at = NOW() WHERE id = $1`, [
          reservation.id,
        ]);
        appMetrics.paymentsSucceeded += 1;
        appMetrics.reservationsConfirmed += 1;
        recordMetric('tripsphere.booking.confirmed', 1);
        await enqueueNotificationInTx(db, {
          userId: reservation.traveler_id,
          reservationId: reservation.id,
          eventType: 'BOOKING_CONFIRMED',
          title: `Booking confirmed: ${reservation.confirmation_code}`,
          message: `Payment succeeded and your reservation ${reservation.confirmation_code} is confirmed.`,
        });
      }
      return { duplicate: false, status: 'CONFIRMED', reservationId: reservation.id };
    }

    // Payment failed: release reserved inventory atomically if pending_payment!
    await db.query(
      `UPDATE payments SET status = 'FAILED', failure_reason = $2, updated_at = NOW() WHERE id = $1`,
      [payment.id, params.payload.failureReason ?? 'Sandbox payment declined']
    );
    if (reservation.status === 'PENDING_PAYMENT') {
      await db.query(`UPDATE reservations SET status = 'PAYMENT_FAILED', updated_at = NOW() WHERE id = $1`, [
        reservation.id,
      ]);
      await db.query(
        `UPDATE room_inventory
         SET reserved_units = GREATEST(0, reserved_units - $1), updated_at = NOW()
         WHERE room_type_id = $2 AND stay_date >= $3::date AND stay_date < $4::date`,
        [
          reservation.units,
          reservation.room_type_id,
          normalizeDateValue(reservation.check_in),
          normalizeDateValue(reservation.check_out),
        ]
      );
      appMetrics.paymentsFailed += 1;
      recordMetric('tripsphere.payment.failed', 1);
      await enqueueNotificationInTx(db, {
        userId: reservation.traveler_id,
        reservationId: reservation.id,
        eventType: 'PAYMENT_FAILED',
        title: `Payment failed: ${reservation.confirmation_code}`,
        message: 'Your payment could not be captured. No rooms were charged or held.',
      });
    }
    return { duplicate: false, status: 'PAYMENT_FAILED', reservationId: reservation.id };
  });
}

/** Simulates reconciling local inventory against an external Hotel PMS allotment feed. */
export async function reconcilePropertyWithPms(
  propertyId: string,
  opts: { simulateOutage?: boolean; pmsAllotmentDelta?: number; actorId: string; actorRole: string; requestId?: string }
): Promise<{
  propertyId: string;
  pmsExternalId: string;
  datesChecked: number;
  driftsDetected: number;
  reconciledDates: number;
}> {
  if (opts.simulateOutage) {
    await query(
      `INSERT INTO audit_logs (id, actor_id, actor_role, action, entity_type, entity_id, request_id, metadata)
       VALUES ($1, $2, $3, 'PMS_SYNC_OUTAGE', 'property', $4, $5, '{"status":"upstream_503"}'::jsonb)`,
      [newId('aud'), opts.actorId, opts.actorRole, propertyId, opts.requestId ?? null]
    );
    throw new AppError(503, 'PMS_PROVIDER_UNAVAILABLE', 'External hotel PMS channel manager timed out (simulated outage)');
  }

  return withTransaction(async (db) => {
    const propRes = await db.query<{ id: string; pms_external_id: string | null }>(
      'SELECT id, pms_external_id FROM properties WHERE id = $1',
      [propertyId]
    );
    if (propRes.rowCount === 0) {
      throw new AppError(404, 'PROPERTY_NOT_FOUND', 'Property not found');
    }

    const roomsRes = await db.query<{ id: string; total_units: number }>(
      'SELECT id, total_units FROM room_types WHERE property_id = $1',
      [propertyId]
    );

    const today = new Date();
    const start = formatIsoDate(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())));
    const end = formatIsoDate(
      addUtcDays(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())), 14)
    );

    let datesChecked = 0;
    let driftsDetected = 0;
    let reconciledDates = 0;

    for (const room of roomsRes.rows) {
      const invRows = await db.query<{
        stay_date: unknown;
        total_units: number;
        reserved_units: number;
        held_units: number;
        pms_allotment: number | null;
      }>(
        `SELECT stay_date, total_units, reserved_units, held_units, pms_allotment
         FROM room_inventory
         WHERE room_type_id = $1 AND stay_date >= $2::date AND stay_date < $3::date
         ORDER BY stay_date ASC FOR UPDATE`,
        [room.id, start, end]
      );

      for (const row of invRows.rows) {
        datesChecked += 1;
        const expectedExternal = Math.max(
          row.reserved_units + row.held_units,
          room.total_units + (opts.pmsAllotmentDelta ?? 0)
        );
        if (row.total_units !== expectedExternal || row.pms_allotment !== expectedExternal) {
          driftsDetected += 1;
          await db.query(
            `UPDATE room_inventory
             SET total_units = $1, pms_allotment = $1, updated_at = NOW()
             WHERE room_type_id = $2 AND stay_date = $3::date`,
            [expectedExternal, room.id, normalizeDateValue(row.stay_date)]
          );
          reconciledDates += 1;
        }
      }
    }

    await recordAuditLog(db, {
      actorId: opts.actorId,
      actorRole: opts.actorRole,
      action: 'PMS_RECONCILE',
      entityType: 'property',
      entityId: propertyId,
      requestId: opts.requestId,
      metadata: { datesChecked, driftsDetected, reconciledDates },
    });

    return {
      propertyId,
      pmsExternalId: propRes.rows[0].pms_external_id ?? 'PMS-UNLINKED',
      datesChecked,
      driftsDetected,
      reconciledDates,
    };
  });
}
