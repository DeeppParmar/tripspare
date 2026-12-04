import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction } from '../../db/pool.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { releaseHold, sweepAllExpiredHolds } from '../../services/consistencyEngine.js';
import { enqueueNotificationInTx, recordAuditLog } from '../../services/integrations.js';
import { newId } from '../../utils/crypto.js';
import { normalizeDateValue } from '../../utils/dates.js';
import { AppError, asyncHandler, sendOk } from '../../utils/errors.js';
import { appMetrics, recordMetric } from '../../utils/metrics.js';

export const supportRouter = Router();

supportRouter.get(
  '/notifications/mine',
  requireAuth,
  asyncHandler(async (req, res) => {
    const rows = await query<Record<string, unknown>>(
      `SELECT * FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 30`,
      [req.user!.id]
    );
    sendOk(req, res, { items: rows.rows });
  })
);

supportRouter.post(
  '/notifications/:id/read',
  requireAuth,
  asyncHandler(async (req, res) => {
    await query('UPDATE notifications SET is_read = TRUE WHERE id = $1 AND user_id = $2', [
      req.params.id,
      req.user!.id,
    ]);
    sendOk(req, res, { read: true });
  })
);

supportRouter.get(
  '/support/cases',
  requireAuth,
  requireRole('support_agent', 'platform_admin'),
  asyncHandler(async (req, res) => {
    await sweepAllExpiredHolds();

    const bookingsRes = await query<Record<string, unknown>>(
      `SELECT r.id, r.confirmation_code, r.status, r.check_in, r.check_out, r.total_cents, r.currency,
              r.cancellation_policy, r.cancellation_fee_cents, r.cancellation_reason, r.created_at,
              p.name AS property_name, p.destination,
              g.full_name AS guest_name, g.email AS guest_email,
              pay.id AS payment_id, pay.status AS payment_status, pay.card_last4, pay.failure_reason,
              ref.id AS refund_id, ref.amount_cents AS refund_amount_cents, ref.status AS refund_status
       FROM reservations r
       JOIN properties p ON p.id = r.property_id
       LEFT JOIN reservation_guests g ON g.reservation_id = r.id AND g.is_primary = TRUE
       LEFT JOIN payments pay ON pay.reservation_id = r.id
       LEFT JOIN refunds ref ON ref.reservation_id = r.id
       ORDER BY r.created_at DESC
       LIMIT 40`
    );

    const activeHoldsRes = await query<Record<string, unknown>>(
      `SELECT h.*, p.name AS property_name, rt.name AS room_name, u.email AS traveler_email
       FROM inventory_holds h
       JOIN properties p ON p.id = h.property_id
       JOIN room_types rt ON rt.id = h.room_type_id
       JOIN users u ON u.id = h.traveler_id
       WHERE h.status = 'ACTIVE'
       ORDER BY h.expires_at ASC`
    );

    const notificationsRes = await query<Record<string, unknown>>(
      `SELECT n.*, u.email AS recipient_email
       FROM notifications n
       JOIN users u ON u.id = n.user_id
       WHERE n.channel = 'EMAIL'
       ORDER BY n.created_at DESC
       LIMIT 30`
    );

    sendOk(req, res, {
      bookings: bookingsRes.rows.map((r) => ({
        ...r,
        check_in: normalizeDateValue(r.check_in),
        check_out: normalizeDateValue(r.check_out),
      })),
      activeHolds: activeHoldsRes.rows.map((h) => ({
        ...h,
        check_in: normalizeDateValue(h.check_in),
        check_out: normalizeDateValue(h.check_out),
      })),
      emailOutbox: notificationsRes.rows,
    });
  })
);

supportRouter.post(
  '/support/holds/:holdId/release',
  requireAuth,
  requireRole('support_agent', 'platform_admin'),
  asyncHandler(async (req, res) => {
    const released = await releaseHold({
      holdId: String(req.params.holdId),
      actorId: req.user!.id,
      actorRole: req.user!.role,
      requestId: req.requestId,
    });
    sendOk(req, res, released);
  })
);

const refundSchema = z.object({
  reservationId: z.string().min(1),
  amountCents: z.number().int().positive(),
  reason: z.string().min(3).max(300),
});

supportRouter.post(
  '/support/refunds',
  requireAuth,
  requireRole('support_agent', 'platform_admin'),
  asyncHandler(async (req, res) => {
    const parsed = refundSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid refund request', parsed.error.flatten());
    }

    const result = await withTransaction(async (db) => {
      const bookingRes = await db.query<{ id: string; confirmation_code: string; traveler_id: string; currency: string }>(
        'SELECT id, confirmation_code, traveler_id, currency FROM reservations WHERE id = $1 FOR UPDATE',
        [parsed.data.reservationId]
      );
      if (bookingRes.rowCount === 0) throw new AppError(404, 'RESERVATION_NOT_FOUND', 'Reservation not found');
      const booking = bookingRes.rows[0];

      const payRes = await db.query<{ id: string; amount_cents: number; status: string }>(
        `SELECT id, amount_cents, status FROM payments WHERE reservation_id = $1 AND status = 'SUCCEEDED' LIMIT 1 FOR UPDATE`,
        [booking.id]
      );
      if (payRes.rowCount === 0) {
        throw new AppError(409, 'NO_SUCCEEDED_PAYMENT', 'Cannot refund a reservation without a captured payment');
      }
      const payment = payRes.rows[0];

      const prevRefunds = await db.query<{ total: string }>(
        `SELECT COALESCE(SUM(amount_cents), 0)::text AS total FROM refunds WHERE payment_id = $1 AND status = 'SUCCEEDED'`,
        [payment.id]
      );
      const alreadyRefunded = Number(prevRefunds.rows[0]?.total ?? 0);
      if (alreadyRefunded + parsed.data.amountCents > payment.amount_cents) {
        throw new AppError(
          409,
          'REFUND_EXCEEDS_CAPTURED',
          `Remaining refundable balance is $${((payment.amount_cents - alreadyRefunded) / 100).toFixed(2)}`
        );
      }

      const refundId = newId('ref');
      await db.query(
        `INSERT INTO refunds (id, reservation_id, payment_id, amount_cents, currency, reason, status, initiated_by, provider_refund_id, completed_at)
         VALUES ($1,$2,$3,$4,$5,$6,'SUCCEEDED',$7,$8,NOW())`,
        [
          refundId,
          booking.id,
          payment.id,
          parsed.data.amountCents,
          booking.currency,
          parsed.data.reason.trim(),
          req.user!.id,
          `re_${crypto.randomBytes(8).toString('hex')}`,
        ]
      );

      appMetrics.refundsIssued += 1;
      recordMetric('tripsphere.refund.issued', 1);

      await enqueueNotificationInTx(db, {
        userId: booking.traveler_id,
        reservationId: booking.id,
        eventType: 'SUPPORT_REFUND_ISSUED',
        title: `Refund processed: ${booking.confirmation_code}`,
        message: `Support issued a refund of $${(parsed.data.amountCents / 100).toFixed(2)} (${parsed.data.reason.trim()}).`,
      });

      await recordAuditLog(db, {
        actorId: req.user!.id,
        actorRole: req.user!.role,
        action: 'SUPPORT_REFUND_ISSUED',
        entityType: 'refund',
        entityId: refundId,
        requestId: req.requestId,
        metadata: { reservationId: booking.id, amountCents: parsed.data.amountCents },
      });

      return { id: refundId, reservationId: booking.id, amountCents: parsed.data.amountCents, status: 'SUCCEEDED' };
    });

    sendOk(req, res, result, 201);
  })
);
