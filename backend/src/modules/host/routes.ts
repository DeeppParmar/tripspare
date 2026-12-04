import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction } from '../../db/pool.js';
import { assertPropertyAccess, requireAuth, requireRole } from '../../middleware/auth.js';
import { sweepAllExpiredHolds } from '../../services/consistencyEngine.js';
import { reconcilePropertyWithPms, recordAuditLog } from '../../services/integrations.js';
import { newId } from '../../utils/crypto.js';
import { addUtcDays, enumerateStayNights, formatIsoDate, normalizeDateValue } from '../../utils/dates.js';
import { AppError, asyncHandler, sendOk } from '../../utils/errors.js';

export const hostRouter = Router();

hostRouter.use(requireAuth, requireRole('property_manager', 'platform_admin'));

hostRouter.get(
  '/properties',
  asyncHandler(async (req, res) => {
    await sweepAllExpiredHolds();
    const user = req.user!;

    const propsRes =
      user.role === 'platform_admin'
        ? await query<Record<string, unknown>>('SELECT * FROM properties ORDER BY destination, name')
        : await query<Record<string, unknown>>(
            `SELECT p.* FROM properties p
             JOIN property_staff ps ON ps.property_id = p.id
             WHERE ps.user_id = $1
             ORDER BY p.destination, p.name`,
            [user.id]
          );

    const propIds = propsRes.rows.map((p) => String(p.id));
    if (propIds.length === 0) {
      return sendOk(req, res, { properties: [] });
    }

    const roomsRes = await query<Record<string, unknown>>(
      'SELECT * FROM room_types WHERE property_id = ANY($1::text[]) ORDER BY base_rate_cents ASC',
      [propIds]
    );
    const plansRes = await query<Record<string, unknown>>(
      'SELECT * FROM rate_plans WHERE property_id = ANY($1::text[]) ORDER BY created_at ASC',
      [propIds]
    );

    const today = new Date();
    const base = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
    const start = formatIsoDate(base);
    const end = formatIsoDate(addUtcDays(base, 14));

    const invRes = await query<{
      room_type_id: string;
      stay_date: unknown;
      total_units: number;
      reserved_units: number;
      held_units: number;
      pms_allotment: number | null;
    }>(
      `SELECT room_type_id, stay_date, total_units, reserved_units, held_units, pms_allotment
       FROM room_inventory
       WHERE room_type_id = ANY($1::text[]) AND stay_date >= $2::date AND stay_date < $3::date
       ORDER BY stay_date ASC`,
      [roomsRes.rows.map((r) => String(r.id)), start, end]
    );

    const properties = propsRes.rows.map((p) => {
      const propRooms = roomsRes.rows
        .filter((r) => r.property_id === p.id)
        .map((r) => ({
          ...r,
          ratePlans: plansRes.rows.filter((pl) => pl.room_type_id === r.id),
          inventoryNext14Days: invRes.rows
            .filter((i) => i.room_type_id === r.id)
            .map((i) => ({
              stayDate: normalizeDateValue(i.stay_date),
              totalUnits: i.total_units,
              reservedUnits: i.reserved_units,
              heldUnits: i.held_units,
              availableUnits: Math.max(0, i.total_units - i.reserved_units - i.held_units),
              pmsAllotment: i.pms_allotment,
            })),
        }));
      return { ...p, rooms: propRooms };
    });

    sendOk(req, res, { properties });
  })
);

const createRoomSchema = z.object({
  name: z.string().min(2).max(100),
  bedConfig: z.string().min(2).max(80),
  maxGuests: z.number().int().min(1).max(12),
  baseRateCents: z.number().int().min(1000).max(5000000),
  totalUnits: z.number().int().min(1).max(100),
  areaSqm: z.number().int().min(10).max(500).default(30),
  amenities: z.array(z.string()).default([]),
});

hostRouter.post(
  '/properties/:propertyId/rooms',
  asyncHandler(async (req, res) => {
    const propertyId = String(req.params.propertyId);
    await assertPropertyAccess(req.user!, propertyId);
    const parsed = createRoomSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid room type payload', parsed.error.flatten());
    }

    const created = await withTransaction(async (db) => {
      const roomId = newId('rm');
      await db.query(
        `INSERT INTO room_types (id, property_id, name, bed_config, max_guests, base_rate_cents, total_units, area_sqm, amenities)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,
        [
          roomId,
          propertyId,
          parsed.data.name.trim(),
          parsed.data.bedConfig.trim(),
          parsed.data.maxGuests,
          parsed.data.baseRateCents,
          parsed.data.totalUnits,
          parsed.data.areaSqm,
          JSON.stringify(parsed.data.amenities),
        ]
      );

      const planId = newId('rp');
      await db.query(
        `INSERT INTO rate_plans (id, property_id, room_type_id, name, meal_plan, refundable, discount_bps, tax_bps)
         VALUES ($1,$2,$3,'Standard Flexible Rate','ROOM_ONLY',TRUE,0,1200)`,
        [planId, req.params.propertyId, roomId]
      );

      const today = new Date();
      const base = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
      for (let offset = 0; offset < 120; offset++) {
        const d = formatIsoDate(addUtcDays(base, offset));
        await db.query(
          `INSERT INTO room_inventory (room_type_id, stay_date, total_units, reserved_units, held_units, pms_allotment)
           VALUES ($1, $2::date, $3, 0, 0, $3) ON CONFLICT DO NOTHING`,
          [roomId, d, parsed.data.totalUnits]
        );
      }

      await recordAuditLog(db, {
        actorId: req.user!.id,
        actorRole: req.user!.role,
        action: 'ROOM_TYPE_CREATED',
        entityType: 'room_type',
        entityId: roomId,
        requestId: req.requestId,
        metadata: { propertyId, name: parsed.data.name },
      });

      return { id: roomId, defaultRatePlanId: planId };
    });

    sendOk(req, res, created, 201);
  })
);

const updateInventorySchema = z.object({
  roomTypeId: z.string().min(1),
  startDate: z.string(),
  endDate: z.string(), // exclusive checkout-style end date
  totalUnits: z.number().int().min(0).max(200),
});

hostRouter.patch(
  '/inventory',
  asyncHandler(async (req, res) => {
    const parsed = updateInventorySchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid inventory update payload', parsed.error.flatten());
    }
    const nights = enumerateStayNights(parsed.data.startDate, parsed.data.endDate);

    const roomRes = await query<{ property_id: string }>('SELECT property_id FROM room_types WHERE id = $1', [
      parsed.data.roomTypeId,
    ]);
    if (roomRes.rowCount === 0) throw new AppError(404, 'ROOM_TYPE_NOT_FOUND', 'Room type not found');
    await assertPropertyAccess(req.user!, roomRes.rows[0].property_id);

    const updated = await withTransaction(async (db) => {
      const existing = await db.query<{ stay_date: unknown; reserved_units: number; held_units: number }>(
        `SELECT stay_date, reserved_units, held_units
         FROM room_inventory
         WHERE room_type_id = $1 AND stay_date >= $2::date AND stay_date < $3::date
         ORDER BY stay_date ASC FOR UPDATE`,
        [parsed.data.roomTypeId, parsed.data.startDate, parsed.data.endDate]
      );

      for (const row of existing.rows) {
        const committed = row.reserved_units + row.held_units;
        if (parsed.data.totalUnits < committed) {
          throw new AppError(
            409,
            'INVENTORY_BELOW_COMMITTED',
            `Cannot lower allotment to ${parsed.data.totalUnits} on ${normalizeDateValue(row.stay_date)}; ${committed} unit(s) already reserved/held`
          );
        }
      }

      for (const d of nights) {
        await db.query(
          `INSERT INTO room_inventory (room_type_id, stay_date, total_units, reserved_units, held_units, pms_allotment)
           VALUES ($1, $2::date, $3, 0, 0, $3)
           ON CONFLICT (room_type_id, stay_date)
           DO UPDATE SET total_units = $3, updated_at = NOW()`,
          [parsed.data.roomTypeId, d, parsed.data.totalUnits]
        );
      }

      await recordAuditLog(db, {
        actorId: req.user!.id,
        actorRole: req.user!.role,
        action: 'INVENTORY_UPDATED',
        entityType: 'room_type',
        entityId: parsed.data.roomTypeId,
        requestId: req.requestId,
        metadata: { startDate: parsed.data.startDate, endDate: parsed.data.endDate, totalUnits: parsed.data.totalUnits },
      });

      return { roomTypeId: parsed.data.roomTypeId, datesUpdated: nights.length, totalUnits: parsed.data.totalUnits };
    });

    sendOk(req, res, updated);
  })
);

const updateRatePlanSchema = z.object({
  discountBps: z.number().int().min(0).max(5000).optional(),
  taxBps: z.number().int().min(0).max(3000).optional(),
  weekendMultiplierBps: z.number().int().min(5000).max(30000).optional(),
  extraGuestFeeCents: z.number().int().min(0).max(50000).optional(),
  refundable: z.boolean().optional(),
  baseRateCents: z.number().int().min(1000).max(5000000).optional(),
});

hostRouter.patch(
  '/rate-plans/:ratePlanId',
  asyncHandler(async (req, res) => {
    const parsed = updateRatePlanSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid rate plan update', parsed.error.flatten());
    }

    const planRes = await query<{ id: string; property_id: string; room_type_id: string }>(
      'SELECT id, property_id, room_type_id FROM rate_plans WHERE id = $1',
      [req.params.ratePlanId]
    );
    if (planRes.rowCount === 0) throw new AppError(404, 'RATE_PLAN_NOT_FOUND', 'Rate plan not found');
    const plan = planRes.rows[0];
    await assertPropertyAccess(req.user!, plan.property_id);

    await withTransaction(async (db) => {
      if (parsed.data.baseRateCents !== undefined) {
        await db.query('UPDATE room_types SET base_rate_cents = $2 WHERE id = $1', [
          plan.room_type_id,
          parsed.data.baseRateCents,
        ]);
      }
      await db.query(
        `UPDATE rate_plans
         SET discount_bps = COALESCE($2, discount_bps),
             tax_bps = COALESCE($3, tax_bps),
             weekend_multiplier_bps = COALESCE($4, weekend_multiplier_bps),
             extra_guest_fee_cents = COALESCE($5, extra_guest_fee_cents),
             refundable = COALESCE($6, refundable)
         WHERE id = $1`,
        [
          plan.id,
          parsed.data.discountBps ?? null,
          parsed.data.taxBps ?? null,
          parsed.data.weekendMultiplierBps ?? null,
          parsed.data.extraGuestFeeCents ?? null,
          parsed.data.refundable ?? null,
        ]
      );
      await recordAuditLog(db, {
        actorId: req.user!.id,
        actorRole: req.user!.role,
        action: 'RATE_PLAN_UPDATED',
        entityType: 'rate_plan',
        entityId: plan.id,
        requestId: req.requestId,
        metadata: parsed.data,
      });
    });

    sendOk(req, res, { id: plan.id, updated: true });
  })
);

hostRouter.post(
  '/reservations/:reservationId/checkin',
  asyncHandler(async (req, res) => {
    const resRow = await query<{ id: string; property_id: string; status: string }>(
      'SELECT id, property_id, status FROM reservations WHERE id = $1',
      [req.params.reservationId]
    );
    if (resRow.rowCount === 0) throw new AppError(404, 'RESERVATION_NOT_FOUND', 'Reservation not found');
    const booking = resRow.rows[0];
    await assertPropertyAccess(req.user!, booking.property_id);

    const nextStatus = booking.status === 'CONFIRMED' ? 'CHECKED_IN' : booking.status === 'CHECKED_IN' ? 'COMPLETED' : null;
    if (!nextStatus) {
      throw new AppError(409, 'INVALID_STATUS_TRANSITION', `Reservation in status ${booking.status} cannot be checked in/completed`);
    }

    await query('UPDATE reservations SET status = $2, updated_at = NOW() WHERE id = $1', [booking.id, nextStatus]);
    sendOk(req, res, { id: booking.id, status: nextStatus });
  })
);

hostRouter.post(
  '/properties/:propertyId/pms-reconcile',
  asyncHandler(async (req, res) => {
    const propertyId = String(req.params.propertyId);
    await assertPropertyAccess(req.user!, propertyId);
    const simulateOutage = Boolean(req.body?.simulateOutage);
    const delta = Number(req.body?.pmsAllotmentDelta ?? 0) || 0;
    const result = await reconcilePropertyWithPms(propertyId, {
      simulateOutage,
      pmsAllotmentDelta: delta,
      actorId: req.user!.id,
      actorRole: req.user!.role,
      requestId: req.requestId,
    });
    sendOk(req, res, result);
  })
);
