import { Router } from 'express';
import { z } from 'zod';
import { query } from '../../db/pool.js';
import { optionalAuth, requireAuth, requirePermission } from '../../middleware/auth.js';
import { checkIdempotency } from '../../middleware/idempotency.js';
import {
  cancelReservation,
  createInventoryHold,
  createReservationFromHold,
  payReservationSandbox,
  releaseHold,
  sweepAllExpiredHolds,
} from '../../services/consistencyEngine.js';
import { processPaymentWebhook, recordAuditLog } from '../../services/integrations.js';
import { normalizeDateValue } from '../../utils/dates.js';
import { AppError, asyncHandler, sendOk } from '../../utils/errors.js';

export const bookingsRouter = Router();

const holdSchema = z.object({
  propertyId: z.string().min(1),
  roomTypeId: z.string().min(1),
  ratePlanId: z.string().min(1),
  checkIn: z.string(),
  checkOut: z.string(),
  units: z.number().int().min(1).max(5).default(1),
  guestsCount: z.number().int().min(1).max(12).default(2),
  promoCode: z.string().max(24).optional(),
  ttlMinutes: z.number().int().min(1).max(30).optional(),
});

bookingsRouter.post(
  '/holds',
  requireAuth,
  requirePermission('holds:create'),
  checkIdempotency,
  asyncHandler(async (req, res) => {
    const parsed = holdSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid hold payload', parsed.error.flatten());
    }
    const hold = await createInventoryHold({
      travelerId: req.user!.id,
      ...parsed.data,
      requestId: req.requestId,
    });
    sendOk(req, res, hold, 201);
  })
);

bookingsRouter.get(
  '/holds/mine',
  requireAuth,
  requirePermission('holds:read_own'),
  asyncHandler(async (req, res) => {
    await sweepAllExpiredHolds();
    const rows = await query<Record<string, unknown>>(
      `SELECT h.*, p.name AS property_name, p.destination, rt.name AS room_name, rp.name AS rate_plan_name
       FROM inventory_holds h
       JOIN properties p ON p.id = h.property_id
       JOIN room_types rt ON rt.id = h.room_type_id
       JOIN rate_plans rp ON rp.id = h.rate_plan_id
       WHERE h.traveler_id = $1
       ORDER BY h.created_at DESC
       LIMIT 20`,
      [req.user!.id]
    );
    sendOk(req, res, {
      holds: rows.rows.map((r) => ({
        ...r,
        check_in: normalizeDateValue(r.check_in),
        check_out: normalizeDateValue(r.check_out),
      })),
    });
  })
);

bookingsRouter.delete(
  '/holds/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const result = await releaseHold({
      holdId: String(req.params.id),
      actorId: req.user!.id,
      actorRole: req.user!.role,
      requestId: req.requestId,
    });
    sendOk(req, res, result);
  })
);

const createReservationSchema = z.object({
  holdId: z.string().min(1),
  guest: z.object({
    fullName: z.string().min(2).max(120),
    email: z.string().email().max(160),
    phone: z.string().max(30).optional(),
  }),
  specialRequests: z.string().max(500).optional(),
});

bookingsRouter.post(
  '/reservations',
  requireAuth,
  requirePermission('bookings:create'),
  checkIdempotency,
  asyncHandler(async (req, res) => {
    const parsed = createReservationSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid reservation payload', parsed.error.flatten());
    }
    const created = await createReservationFromHold({
      travelerId: req.user!.id,
      holdId: parsed.data.holdId,
      guest: parsed.data.guest,
      specialRequests: parsed.data.specialRequests,
      requestId: req.requestId,
    });
    sendOk(req, res, created, 201);
  })
);

bookingsRouter.get(
  '/reservations',
  requireAuth,
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const statusFilter = req.query.status ? String(req.query.status) : null;
    const page = Math.max(1, Number(req.query.page ?? 1) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 20) || 20));
    const offset = (page - 1) * limit;

    let sql = `
      SELECT r.id, r.confirmation_code, r.traveler_id, r.property_id, r.room_type_id,
             r.rate_plan_id, r.check_in, r.check_out, r.nights, r.units, r.guests_count,
             r.subtotal_cents, r.discount_cents, r.tax_cents, r.total_cents, r.currency,
             r.cancellation_policy, r.status, r.special_requests, r.cancelled_at,
             r.cancellation_reason, r.cancellation_fee_cents, r.created_at,
             p.name AS property_name, p.destination, p.country, p.address,
             p.check_in_time, p.check_out_time, p.timezone,
             rt.name AS room_name, rp.name AS rate_plan_name,
             g.full_name AS guest_name, g.email AS guest_email,
             pay.status AS payment_status, pay.card_last4, pay.failure_reason,
             COALESCE(ref.amount_cents, 0) AS refund_amount_cents,
             ref.status AS refund_status
      FROM reservations r
      JOIN properties p ON p.id = r.property_id
      JOIN room_types rt ON rt.id = r.room_type_id
      JOIN rate_plans rp ON rp.id = r.rate_plan_id
      LEFT JOIN reservation_guests g ON g.reservation_id = r.id AND g.is_primary = TRUE
      LEFT JOIN payments pay ON pay.reservation_id = r.id
      LEFT JOIN refunds ref ON ref.reservation_id = r.id
    `;
    const params: unknown[] = [];
    const where: string[] = [];

    if (user.role === 'traveler') {
      params.push(user.id);
      where.push(`r.traveler_id = $${params.length}`);
    } else if (user.role === 'property_manager') {
      params.push(user.id);
      where.push(`EXISTS (SELECT 1 FROM property_staff ps WHERE ps.property_id = r.property_id AND ps.user_id = $${params.length})`);
    }

    if (statusFilter) {
      params.push(statusFilter);
      where.push(`r.status = $${params.length}`);
    }

    if (where.length > 0) sql += ` WHERE ${where.join(' AND ')}`;
    params.push(limit, offset);
    sql += ` ORDER BY r.created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`;

    const rows = await query<Record<string, unknown>>(sql, params);
    sendOk(req, res, {
      items: rows.rows.map((r) => ({
        ...r,
        check_in: normalizeDateValue(r.check_in),
        check_out: normalizeDateValue(r.check_out),
      })),
      pagination: { page, limit },
    });
  })
);

bookingsRouter.get(
  '/reservations/lookup',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const code = String(req.query.code ?? '').trim().toUpperCase();
    const email = String(req.query.email ?? '').trim().toLowerCase();
    if (!code) throw new AppError(400, 'VALIDATION_ERROR', 'Confirmation code is required');

    const rows = await query<{
      id: string;
      confirmation_code: string;
      traveler_id: string;
      property_id: string;
      property_name: string;
      destination: string;
      room_name: string;
      check_in: unknown;
      check_out: unknown;
      nights: number;
      total_cents: number;
      currency: string;
      status: string;
      guest_name: string;
      guest_email: string;
      payment_status: string;
    }>(
      `SELECT r.id, r.confirmation_code, r.traveler_id, r.property_id, r.check_in, r.check_out,
              r.nights, r.total_cents, r.currency, r.status,
              p.name AS property_name, p.destination, rt.name AS room_name,
              g.full_name AS guest_name, g.email AS guest_email, pay.status AS payment_status
       FROM reservations r
       JOIN properties p ON p.id = r.property_id
       JOIN room_types rt ON rt.id = r.room_type_id
       LEFT JOIN reservation_guests g ON g.reservation_id = r.id AND g.is_primary = TRUE
       LEFT JOIN payments pay ON pay.reservation_id = r.id
       WHERE UPPER(r.confirmation_code) = $1`,
      [code]
    );
    if (rows.rowCount === 0) throw new AppError(404, 'RESERVATION_NOT_FOUND', 'Booking reference not found');
    const row = rows.rows[0];

    const user = req.user;
    const isStaffSupport = user && (user.role === 'support_agent' || user.role === 'platform_admin');
    const isOwner = user && user.id === row.traveler_id;
    const matchesGuestEmail = Boolean(email && row.guest_email.toLowerCase() === email);

    if (!isStaffSupport && !isOwner && !matchesGuestEmail) {
      throw new AppError(403, 'BOOKING_ACCESS_DENIED', 'Provide matching traveler email or sign in as the booking owner');
    }

    if (user) {
      await query(
        `INSERT INTO audit_logs (id, actor_id, actor_role, action, entity_type, entity_id, request_id, metadata)
         VALUES ('aud_' || SUBSTR(MD5(RANDOM()::text), 1, 16), $1, $2, 'BOOKING_REFERENCE_LOOKUP', 'reservation', $3, $4, $5::jsonb)`,
        [user.id, user.role, row.id, req.requestId, JSON.stringify({ code })]
      ).catch(() => undefined);
    }

    sendOk(req, res, {
      ...row,
      check_in: normalizeDateValue(row.check_in),
      check_out: normalizeDateValue(row.check_out),
    });
  })
);

async function fetchAuthorizedReservation(
  reservationId: string,
  user: NonNullable<Express.Request['user']>
): Promise<Record<string, any>> {
  const rows = await query<Record<string, any>>(
    `SELECT r.*, p.name AS property_name, p.destination, p.country, p.address,
            p.latitude, p.longitude, p.check_in_time, p.check_out_time, p.timezone,
            rt.name AS room_name, rt.bed_config, rp.name AS rate_plan_name, rp.meal_plan, rp.refundable,
            g.full_name AS guest_name, g.email AS guest_email, g.phone AS guest_phone,
            pay.id AS payment_id, pay.provider_intent_id, pay.status AS payment_status,
            pay.card_last4, pay.failure_reason, pay.paid_at,
            ref.id AS refund_id, ref.amount_cents AS refund_amount_cents, ref.status AS refund_status,
            ref.reason AS refund_reason, ref.provider_refund_id
     FROM reservations r
     JOIN properties p ON p.id = r.property_id
     JOIN room_types rt ON rt.id = r.room_type_id
     JOIN rate_plans rp ON rp.id = r.rate_plan_id
     LEFT JOIN reservation_guests g ON g.reservation_id = r.id AND g.is_primary = TRUE
     LEFT JOIN payments pay ON pay.reservation_id = r.id
     LEFT JOIN refunds ref ON ref.reservation_id = r.id
     WHERE r.id = $1`,
    [reservationId]
  );
  if (rows.rowCount === 0) throw new AppError(404, 'RESERVATION_NOT_FOUND', 'Reservation not found');
  const booking = rows.rows[0];

  if (user.role === 'traveler' && booking.traveler_id !== user.id) {
    throw new AppError(403, 'FORBIDDEN', 'You can only view your own reservations');
  }
  if (user.role === 'property_manager') {
    const staff = await query<{ property_id: string }>(
      'SELECT property_id FROM property_staff WHERE property_id = $1 AND user_id = $2',
      [booking.property_id, user.id]
    );
    if (staff.rowCount === 0) {
      throw new AppError(403, 'PROPERTY_SCOPE_DENIED', 'Reservation belongs to a property outside your assignment');
    }
  }

  return {
    ...booking,
    check_in: normalizeDateValue(booking.check_in),
    check_out: normalizeDateValue(booking.check_out),
  };
}

bookingsRouter.get(
  '/reservations/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const booking = await fetchAuthorizedReservation(String(req.params.id), req.user!);
    sendOk(req, res, booking);
  })
);

bookingsRouter.get(
  '/reservations/:id/itinerary',
  requireAuth,
  asyncHandler(async (req, res) => {
    const b = await fetchAuthorizedReservation(String(req.params.id), req.user!);
    sendOk(req, res, {
      confirmationCode: b.confirmation_code,
      status: b.status,
      property: {
        id: b.property_id,
        name: b.property_name,
        destination: b.destination,
        country: b.country,
        address: b.address,
        latitude: b.latitude,
        longitude: b.longitude,
        checkInTime: b.check_in_time,
        checkOutTime: b.check_out_time,
        timezone: b.timezone,
      },
      stay: {
        checkIn: b.check_in,
        checkOut: b.check_out,
        nights: b.nights,
        units: b.units,
        guestsCount: b.guests_count,
        roomName: b.room_name,
        bedConfig: b.bed_config,
        ratePlanName: b.rate_plan_name,
        mealPlan: b.meal_plan,
      },
      guest: {
        fullName: b.guest_name,
        email: b.guest_email,
        phone: b.guest_phone,
        specialRequests: b.special_requests,
      },
      billing: {
        currency: b.currency,
        subtotalCents: b.subtotal_cents,
        discountCents: b.discount_cents,
        taxCents: b.tax_cents,
        totalCents: b.total_cents,
        paymentStatus: b.payment_status,
        cardLast4: b.card_last4,
        paidAt: b.paid_at,
        refundStatus: b.refund_status,
        refundAmountCents: b.refund_amount_cents,
        cancellationPolicy: b.cancellation_policy,
        cancellationFeeCents: b.cancellation_fee_cents,
      },
    });
  })
);

const paySchema = z.object({
  cardNumber: z.string().min(12).max(24),
  forceFail: z.boolean().optional(),
});

bookingsRouter.post(
  '/reservations/:id/pay',
  requireAuth,
  requirePermission('payments:pay_own'),
  checkIdempotency,
  asyncHandler(async (req, res) => {
    const parsed = paySchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Valid sandbox card details are required', parsed.error.flatten());
    }
    const result = await payReservationSandbox({
      reservationId: String(req.params.id),
      actorId: req.user!.id,
      cardNumber: parsed.data.cardNumber,
      forceFail: parsed.data.forceFail,
      requestId: req.requestId,
    });
    sendOk(req, res, result);
  })
);

const cancelSchema = z.object({
  reason: z.string().min(3).max(300).default('Cancelled by traveler'),
  supportOverrideFullRefund: z.boolean().optional(),
});

bookingsRouter.post(
  '/reservations/:id/cancel',
  requireAuth,
  asyncHandler(async (req, res) => {
    const user = req.user!;
    if (!['traveler', 'support_agent', 'platform_admin'].includes(user.role)) {
      throw new AppError(403, 'FORBIDDEN', 'Property managers cannot cancel traveler bookings directly');
    }
    const parsed = cancelSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid cancellation request');
    }
    const result = await cancelReservation({
      reservationId: String(req.params.id),
      actorId: user.id,
      actorRole: user.role as 'traveler' | 'support_agent' | 'platform_admin',
      reason: parsed.data.reason,
      supportOverrideFullRefund: parsed.data.supportOverrideFullRefund,
      requestId: req.requestId,
    });
    sendOk(req, res, result);
  })
);

const webhookSchema = z.object({
  eventId: z.string().min(1),
  eventType: z.enum(['payment.succeeded', 'payment.failed']),
  providerIntentId: z.string().min(1),
  amountCents: z.number().int().nonnegative(),
  cardLast4: z.string().optional(),
  failureReason: z.string().optional(),
});

bookingsRouter.post(
  '/webhooks/payments',
  asyncHandler(async (req, res) => {
    const signature = req.header('x-tripsphere-signature') ?? '';
    const parsed = webhookSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid webhook payload');
    }
    const rawBody = (req as unknown as { rawBody?: string }).rawBody ?? JSON.stringify(req.body);
    const result = await processPaymentWebhook({
      rawBody,
      signature,
      payload: parsed.data,
      requestId: req.requestId,
    });
    sendOk(req, res, result);
  })
);
