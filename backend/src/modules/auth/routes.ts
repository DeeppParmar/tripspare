import crypto from 'node:crypto';
import { Router } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { query, withTransaction } from '../../db/pool.js';
import { ROLE_PERMISSIONS, requireAuth, type UserRole } from '../../middleware/auth.js';
import { hashPassword, newId, sha256Hex, verifyPassword } from '../../utils/crypto.js';
import { AppError, asyncHandler, sendOk } from '../../utils/errors.js';

export const authRouter = Router();

const registerSchema = z.object({
  email: z.string().email().max(160),
  password: z.string().min(8).max(128),
  fullName: z.string().min(2).max(120),
  phone: z.string().max(30).optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

function signAccessToken(user: { id: string; email: string; fullName: string; role: UserRole }): string {
  return jwt.sign(
    { sub: user.id, email: user.email, fullName: user.fullName, role: user.role, type: 'access' },
    env.jwtAccessSecret,
    { expiresIn: `${env.accessTokenTtlMin}m` }
  );
}

async function issueSession(user: { id: string; email: string; fullName: string; role: UserRole }) {
  const accessToken = signAccessToken(user);
  const rawRefresh = `rt_${crypto.randomBytes(32).toString('hex')}`;
  const refreshId = newId('rtk');
  const expiresAt = new Date(Date.now() + env.refreshTokenTtlDays * 86_400_000).toISOString();

  await query(
    `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at) VALUES ($1, $2, $3, $4::timestamptz)`,
    [refreshId, user.id, sha256Hex(rawRefresh), expiresAt]
  );

  return {
    accessToken,
    refreshToken: rawRefresh,
    expiresInSec: env.accessTokenTtlMin * 60,
    user: {
      ...user,
      permissions: Array.from(ROLE_PERMISSIONS[user.role]),
    },
  };
}

function setAuthCookies(res: import('express').Response, accessToken: string, refreshToken: string) {
  const isProd = env.nodeEnv === 'production';
  res.cookie('tripsphere_access', accessToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    maxAge: env.accessTokenTtlMin * 60_000,
    path: '/',
  });
  res.cookie('tripsphere_refresh', refreshToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    maxAge: env.refreshTokenTtlDays * 86_400_000,
    path: '/api/v1/auth',
  });
}

authRouter.post(
  '/register',
  asyncHandler(async (req, res) => {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid registration fields', parsed.error.flatten());
    }
    const email = parsed.data.email.trim().toLowerCase();
    const existing = await query<{ id: string }>('SELECT id FROM users WHERE email = $1', [email]);
    if (existing.rowCount > 0) {
      throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists');
    }

    const userId = newId('usr');
    const role: UserRole = 'traveler';
    await query(
      `INSERT INTO users (id, email, password_hash, full_name, role, phone)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [userId, email, hashPassword(parsed.data.password), parsed.data.fullName.trim(), role, parsed.data.phone?.trim() || null]
    );

    const session = await issueSession({ id: userId, email, fullName: parsed.data.fullName.trim(), role });
    setAuthCookies(res, session.accessToken, session.refreshToken);
    sendOk(req, res, session, 201);
  })
);

authRouter.post(
  '/login',
  asyncHandler(async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Email and password are required');
    }
    const email = parsed.data.email.trim().toLowerCase();
    const userRes = await query<{
      id: string;
      email: string;
      password_hash: string;
      full_name: string;
      role: UserRole;
      is_active: boolean;
    }>('SELECT id, email, password_hash, full_name, role, is_active FROM users WHERE email = $1', [email]);

    const row = userRes.rows[0];
    if (!row || !row.is_active || !verifyPassword(parsed.data.password, row.password_hash)) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    const session = await issueSession({
      id: row.id,
      email: row.email,
      fullName: row.full_name,
      role: row.role,
    });
    setAuthCookies(res, session.accessToken, session.refreshToken);
    sendOk(req, res, session);
  })
);

authRouter.post(
  '/refresh',
  asyncHandler(async (req, res) => {
    const rawRefresh =
      (req.body?.refreshToken as string | undefined) ||
      (req.cookies?.tripsphere_refresh as string | undefined);
    if (!rawRefresh) {
      throw new AppError(401, 'REFRESH_MISSING', 'Refresh token is required');
    }

    const tokenHash = sha256Hex(rawRefresh);
    const rotated = await withTransaction(async (db) => {
      const rtRes = await db.query<{
        id: string;
        user_id: string;
        expires_at: string;
        revoked_at: string | null;
      }>('SELECT id, user_id, expires_at, revoked_at FROM refresh_tokens WHERE token_hash = $1 FOR UPDATE', [
        tokenHash,
      ]);

      if (rtRes.rowCount === 0) {
        throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid');
      }
      const rt = rtRes.rows[0];
      if (rt.revoked_at) {
        // Token reuse detected: revoke all active refresh tokens for this user
        await db.query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL', [
          rt.user_id,
        ]);
        throw new AppError(401, 'REFRESH_TOKEN_REUSED', 'Session revoked for security; please sign in again');
      }
      if (new Date(rt.expires_at).getTime() <= Date.now()) {
        throw new AppError(401, 'REFRESH_TOKEN_EXPIRED', 'Refresh token has expired');
      }

      const userRes = await db.query<{
        id: string;
        email: string;
        full_name: string;
        role: UserRole;
        is_active: boolean;
      }>('SELECT id, email, full_name, role, is_active FROM users WHERE id = $1', [rt.user_id]);
      const user = userRes.rows[0];
      if (!user || !user.is_active) {
        throw new AppError(401, 'ACCOUNT_INACTIVE', 'Account is inactive');
      }

      const nextRaw = `rt_${crypto.randomBytes(32).toString('hex')}`;
      const nextId = newId('rtk');
      const nextExp = new Date(Date.now() + env.refreshTokenTtlDays * 86_400_000).toISOString();

      await db.query('UPDATE refresh_tokens SET revoked_at = NOW(), replaced_by = $2 WHERE id = $1', [rt.id, nextId]);
      await db.query(
        'INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at) VALUES ($1,$2,$3,$4::timestamptz)',
        [nextId, user.id, sha256Hex(nextRaw), nextExp]
      );

      const mapped = { id: user.id, email: user.email, fullName: user.full_name, role: user.role };
      return {
        accessToken: signAccessToken(mapped),
        refreshToken: nextRaw,
        expiresInSec: env.accessTokenTtlMin * 60,
        user: { ...mapped, permissions: Array.from(ROLE_PERMISSIONS[mapped.role]) },
      };
    });

    setAuthCookies(res, rotated.accessToken, rotated.refreshToken);
    sendOk(req, res, rotated);
  })
);

authRouter.post(
  '/logout',
  asyncHandler(async (req, res) => {
    const rawRefresh =
      (req.body?.refreshToken as string | undefined) ||
      (req.cookies?.tripsphere_refresh as string | undefined);
    if (rawRefresh) {
      await query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL', [
        sha256Hex(rawRefresh),
      ]);
    }
    res.clearCookie('tripsphere_access', { path: '/' });
    res.clearCookie('tripsphere_refresh', { path: '/api/v1/auth' });
    sendOk(req, res, { loggedOut: true });
  })
);

authRouter.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const user = req.user!;
    sendOk(req, res, {
      ...user,
      permissions: Array.from(ROLE_PERMISSIONS[user.role]),
    });
  })
);
