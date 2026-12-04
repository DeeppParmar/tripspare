import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { query } from '../../db/pool.js';
import { requireAuth, requireRole, type UserRole } from '../../middleware/auth.js';
import { sweepAllExpiredHolds } from '../../services/consistencyEngine.js';
import { recordAuditLog } from '../../services/integrations.js';
import { computeDestinationAnalytics } from '../../services/pricingEngine.js';
import { addUtcDays, formatIsoDate } from '../../utils/dates.js';
import { AppError, asyncHandler, sendOk } from '../../utils/errors.js';

export const adminRouter = Router();

// Vercel Schedule / internal job endpoint (protected by CRON_SECRET in prod or admin auth)
adminRouter.post(
  '/internal/jobs/sweep-holds',
  asyncHandler(async (req, res) => {
    const authHeader = req.header('authorization') ?? '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (env.cronSecret && bearer !== env.cronSecret && env.nodeEnv === 'production') {
      throw new AppError(401, 'UNAUTHORIZED_CRON', 'Invalid cron bearer token');
    }
    const expiredCount = await sweepAllExpiredHolds();
    sendOk(req, res, { sweptExpiredHolds: expiredCount });
  })
);

adminRouter.use('/admin', requireAuth, requireRole('platform_admin'));

adminRouter.get(
  '/admin/overview',
  asyncHandler(async (req, res) => {
    const swept = await sweepAllExpiredHolds();

    const today = new Date();
    const base = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
    const start = formatIsoDate(base);
    const end = formatIsoDate(addUtcDays(base, 30));

    const propAgg = await query<{
      property_id: string;
      destination: string;
      country: string;
      total_rn: string;
      reserved_rn: string;
      held_rn: string;
      avg_rate: string;
      rev_cents: string;
    }>(
      `SELECT p.id AS property_id, p.destination, p.country,
              COALESCE(SUM(ri.total_units), 0)::text AS total_rn,
              COALESCE(SUM(ri.reserved_units), 0)::text AS reserved_rn,
              COALESCE(SUM(ri.held_units), 0)::text AS held_rn,
              COALESCE(AVG(rt.base_rate_cents), 0)::text AS avg_rate,
              COALESCE((SELECT SUM(r.total_cents) FROM reservations r WHERE r.property_id = p.id AND r.status IN ('CONFIRMED','CHECKED_IN','COMPLETED')), 0)::text AS rev_cents
       FROM properties p
       LEFT JOIN room_types rt ON rt.property_id = p.id
       LEFT JOIN room_inventory ri ON ri.room_type_id = rt.id AND ri.stay_date >= $1::date AND ri.stay_date < $2::date
       GROUP BY p.id, p.destination, p.country`,
      [start, end]
    );

    const { engine, destinations } = await computeDestinationAnalytics(
      propAgg.rows.map((r) => ({
        destination: r.destination,
        country: r.country,
        property_id: r.property_id,
        total_room_nights: Number(r.total_rn),
        reserved_room_nights: Number(r.reserved_rn),
        held_room_nights: Number(r.held_rn),
        avg_nightly_cents: Math.round(Number(r.avg_rate)),
        confirmed_revenue_cents: Number(r.rev_cents),
      })),
      req.requestId
    );

    const kpisRes = await query<{
      total_properties: string;
      confirmed_bookings: string;
      active_holds: string;
      gross_revenue_cents: string;
      refunds_total_cents: string;
    }>(`
      SELECT
        (SELECT COUNT(*) FROM properties WHERE is_active = TRUE)::text AS total_properties,
        (SELECT COUNT(*) FROM reservations WHERE status IN ('CONFIRMED','CHECKED_IN','COMPLETED'))::text AS confirmed_bookings,
        (SELECT COUNT(*) FROM inventory_holds WHERE status = 'ACTIVE')::text AS active_holds,
        COALESCE((SELECT SUM(amount_cents) FROM payments WHERE status = 'SUCCEEDED'), 0)::text AS gross_revenue_cents,
        COALESCE((SELECT SUM(amount_cents) FROM refunds WHERE status = 'SUCCEEDED'), 0)::text AS refunds_total_cents
    `);

    const consistencyRes = await query<{ violations: string }>(
      `SELECT COUNT(*)::text AS violations FROM room_inventory WHERE reserved_units + held_units > total_units OR reserved_units < 0 OR held_units < 0`
    );

    sendOk(req, res, {
      sweptExpiredHolds: swept,
      analyticsEngine: engine,
      kpis: {
        totalProperties: Number(kpisRes.rows[0]?.total_properties ?? 0),
        confirmedBookings: Number(kpisRes.rows[0]?.confirmed_bookings ?? 0),
        activeHolds: Number(kpisRes.rows[0]?.active_holds ?? 0),
        grossRevenueCents: Number(kpisRes.rows[0]?.gross_revenue_cents ?? 0),
        refundsTotalCents: Number(kpisRes.rows[0]?.refunds_total_cents ?? 0),
        inventoryInvariantViolations: Number(consistencyRes.rows[0]?.violations ?? 0),
      },
      destinations,
    });
  })
);

adminRouter.get(
  '/admin/users',
  asyncHandler(async (req, res) => {
    const rows = await query<{
      id: string;
      email: string;
      full_name: string;
      role: UserRole;
      is_active: boolean;
      created_at: string;
    }>('SELECT id, email, full_name, role, is_active, created_at FROM users ORDER BY created_at ASC');
    sendOk(req, res, { users: rows.rows });
  })
);

const roleUpdateSchema = z.object({
  role: z.enum(['traveler', 'property_manager', 'support_agent', 'platform_admin']),
  isActive: z.boolean().optional(),
});

adminRouter.patch(
  '/admin/users/:id/role',
  asyncHandler(async (req, res) => {
    const parsed = roleUpdateSchema.safeParse(req.body);
    if (!parsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'Invalid role update');
    if (req.params.id === req.user!.id && parsed.data.role !== 'platform_admin') {
      throw new AppError(409, 'CANNOT_DEMOTE_SELF', 'Platform administrator cannot demote their own active session');
    }
    await query('UPDATE users SET role = $2, is_active = COALESCE($3, is_active), updated_at = NOW() WHERE id = $1', [
      req.params.id,
      parsed.data.role,
      parsed.data.isActive ?? null,
    ]);
    await recordAuditLog(
      { query },
      {
        actorId: req.user!.id,
        actorRole: req.user!.role,
        action: 'USER_ROLE_UPDATED',
        entityType: 'user',
        entityId: String(req.params.id),
        requestId: req.requestId,
        metadata: parsed.data,
      }
    );
    sendOk(req, res, { updated: true });
  })
);

adminRouter.get(
  '/admin/staff-assignments',
  asyncHandler(async (req, res) => {
    const rows = await query<Record<string, unknown>>(
      `SELECT ps.property_id, ps.user_id, ps.staff_role, ps.assigned_at,
              p.name AS property_name, p.destination,
              u.full_name, u.email
       FROM property_staff ps
       JOIN properties p ON p.id = ps.property_id
       JOIN users u ON u.id = ps.user_id
       ORDER BY p.name, u.full_name`
    );
    const props = await query<{ id: string; name: string; destination: string }>(
      'SELECT id, name, destination FROM properties ORDER BY name'
    );
    sendOk(req, res, { assignments: rows.rows, properties: props.rows });
  })
);

const assignStaffSchema = z.object({
  propertyId: z.string().min(1),
  userId: z.string().min(1),
  staffRole: z.enum(['owner', 'manager']).default('manager'),
});

adminRouter.post(
  '/admin/staff-assignments',
  asyncHandler(async (req, res) => {
    const parsed = assignStaffSchema.safeParse(req.body);
    if (!parsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'Invalid staff assignment');
    await query(
      `INSERT INTO property_staff (property_id, user_id, staff_role)
       VALUES ($1,$2,$3)
       ON CONFLICT (property_id, user_id) DO UPDATE SET staff_role = $3`,
      [parsed.data.propertyId, parsed.data.userId, parsed.data.staffRole]
    );
    sendOk(req, res, { assigned: true }, 201);
  })
);

adminRouter.delete(
  '/admin/staff-assignments',
  asyncHandler(async (req, res) => {
    const propertyId = String(req.query.propertyId ?? '');
    const userId = String(req.query.userId ?? '');
    if (!propertyId || !userId) throw new AppError(400, 'VALIDATION_ERROR', 'propertyId and userId are required');
    await query('DELETE FROM property_staff WHERE property_id = $1 AND user_id = $2', [propertyId, userId]);
    sendOk(req, res, { removed: true });
  })
);

adminRouter.get(
  '/admin/audit-logs',
  asyncHandler(async (req, res) => {
    const rows = await query<Record<string, unknown>>(
      'SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 60'
    );
    sendOk(req, res, { logs: rows.rows });
  })
);

adminRouter.post(
  '/admin/sweep-holds',
  asyncHandler(async (req, res) => {
    const swept = await sweepAllExpiredHolds();
    sendOk(req, res, { sweptExpiredHolds: swept });
  })
);
