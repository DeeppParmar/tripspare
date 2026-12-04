import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { query } from '../db/pool.js';
import { AppError } from '../utils/errors.js';

export type UserRole = 'traveler' | 'property_manager' | 'support_agent' | 'platform_admin';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
}

export type Permission =
  | 'catalog:read'
  | 'holds:create'
  | 'holds:read_own'
  | 'holds:release_stuck'
  | 'bookings:create'
  | 'bookings:read_own'
  | 'bookings:cancel_own'
  | 'bookings:read_assigned'
  | 'bookings:checkin_assigned'
  | 'bookings:lookup_support'
  | 'bookings:cancel_support'
  | 'payments:pay_own'
  | 'refunds:process'
  | 'properties:manage_assigned'
  | 'properties:manage_all'
  | 'inventory:manage_assigned'
  | 'rates:manage_assigned'
  | 'pms:reconcile_assigned'
  | 'pms:reconcile_all'
  | 'staff:assign'
  | 'users:manage'
  | 'analytics:read_all'
  | 'audit:read_support'
  | 'audit:read_all'
  | 'system:metrics'
  | 'incidents:simulate'
  | 'notifications:read_own'
  | 'notifications:read_all';

export const ROLE_PERMISSIONS: Record<UserRole, ReadonlySet<Permission>> = {
  traveler: new Set<Permission>([
    'catalog:read',
    'holds:create',
    'holds:read_own',
    'bookings:create',
    'bookings:read_own',
    'bookings:cancel_own',
    'payments:pay_own',
    'notifications:read_own',
  ]),
  property_manager: new Set<Permission>([
    'catalog:read',
    'properties:manage_assigned',
    'inventory:manage_assigned',
    'rates:manage_assigned',
    'bookings:read_assigned',
    'bookings:checkin_assigned',
    'pms:reconcile_assigned',
    'notifications:read_own',
  ]),
  support_agent: new Set<Permission>([
    'catalog:read',
    'bookings:lookup_support',
    'bookings:cancel_support',
    'refunds:process',
    'holds:release_stuck',
    'notifications:read_all',
    'audit:read_support',
  ]),
  platform_admin: new Set<Permission>([
    'catalog:read',
    'properties:manage_all',
    'staff:assign',
    'users:manage',
    'analytics:read_all',
    'audit:read_all',
    'pms:reconcile_all',
    'system:metrics',
    'incidents:simulate',
    'notifications:read_own',
  ]),
};

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function extractBearer(req: Request): string | null {
  const header = req.header('authorization');
  if (header && header.toLowerCase().startsWith('bearer ')) {
    return header.slice(7).trim();
  }
  const cookieToken = req.cookies?.tripsphere_access as string | undefined;
  return cookieToken?.trim() || null;
}

export function verifyAccessToken(token: string): AuthUser {
  try {
    const payload = jwt.verify(token, env.jwtAccessSecret) as {
      sub: string;
      email: string;
      fullName: string;
      role: UserRole;
      type: string;
    };
    if (payload.type !== 'access' || !payload.sub || !payload.role) {
      throw new AppError(401, 'INVALID_TOKEN', 'Invalid access token');
    }
    return {
      id: payload.sub,
      email: payload.email,
      fullName: payload.fullName,
      role: payload.role,
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication required or session expired');
  }
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  const token = extractBearer(req);
  if (!token) {
    return next(new AppError(401, 'UNAUTHORIZED', 'Authentication token is missing'));
  }
  try {
    req.user = verifyAccessToken(token);
    next();
  } catch (err) {
    next(err);
  }
}

export function optionalAuth(req: Request, _res: Response, next: NextFunction): void {
  const token = extractBearer(req);
  if (!token) return next();
  try {
    req.user = verifyAccessToken(token);
  } catch {
    // Public endpoint stays accessible even if stale cookie exists
  }
  next();
}

export function requireRole(...roles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
    }
    if (!roles.includes(req.user.role)) {
      return next(new AppError(403, 'FORBIDDEN', `Role '${req.user.role}' is not permitted for this action`));
    }
    next();
  };
}

export function requirePermission(...perms: Permission[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
    }
    const granted = ROLE_PERMISSIONS[req.user.role];
    const missing = perms.filter((p) => !granted.has(p));
    if (missing.length > 0) {
      return next(new AppError(403, 'FORBIDDEN', `Missing required scope: ${missing.join(', ')}`));
    }
    next();
  };
}

/** Verifies that a property_manager is assigned to propertyId (platform_admin bypasses). */
export async function assertPropertyAccess(user: AuthUser, propertyId: string): Promise<void> {
  if (user.role === 'platform_admin') return;
  if (user.role !== 'property_manager') {
    throw new AppError(403, 'FORBIDDEN', 'Only assigned property managers or platform administrators may manage properties');
  }
  const res = await query<{ property_id: string }>(
    'SELECT property_id FROM property_staff WHERE property_id = $1 AND user_id = $2',
    [propertyId, user.id]
  );
  if (res.rowCount === 0) {
    throw new AppError(403, 'PROPERTY_SCOPE_DENIED', 'You are not assigned as staff for this property');
  }
}
