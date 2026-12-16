import { Request, Response, Router } from 'express';
import rateLimit from 'express-rate-limit';
import prisma from '../utils/prisma';
import { comparePassword, hashPassword } from '../utils/hash';
import {
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
  hashToken,
} from '../utils/jwt';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { z } from 'zod';
import { v4 as uuidv4 } from 'uuid';
import { logger } from '../utils/logger';

const router = Router();

const strictAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts, please try again later.' },
});

const refreshLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many token refresh requests, please try again later.' },
});

const sessionReadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many session requests, please try again later.' },
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const refreshSchema = z.object({
  refreshToken: z.string().optional(),
});

const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required'),
    newPassword: z
      .string()
      .min(8, 'New password must be at least 8 characters')
      .max(128, 'New password must be at most 128 characters'),
  })
  .refine((data) => data.currentPassword !== data.newPassword, {
    message: 'New password must differ from current password',
    path: ['newPassword'],
  });

function getAuthCookieBaseOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
  };
}

// Helper for setting HTTP-Only security cookies
function setAuthCookies(res: Response, accessToken: string, refreshToken: string) {
  const baseOptions = getAuthCookieBaseOptions();
  res.cookie('token', accessToken, {
    ...baseOptions,
    maxAge: 15 * 60 * 1000, // 15 minutes
  });

  res.cookie('refreshToken', refreshToken, {
    ...baseOptions,
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
  });
}

function clearAuthCookies(res: Response) {
  const baseOptions = getAuthCookieBaseOptions();
  res.clearCookie('token', baseOptions);
  res.clearCookie('refreshToken', baseOptions);
}

// POST /api/auth/login
router.post('/login', strictAuthLimiter, async (req: Request, res: Response): Promise<void> => {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid email or password format' });
      return;
    }

    const { email, password } = parsed.data;
    const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });

    if (!user) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const valid = await comparePassword(password, user.passwordHash);
    if (!valid) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const family = uuidv4();
    const tokenId = uuidv4();
    const accessToken = signAccessToken({ userId: user.id, email: user.email });
    const refreshToken = signRefreshToken({ userId: user.id, email: user.email, family, tokenId });

    const hashed = hashToken(refreshToken);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    // Save refresh token record in DB
    await prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: hashed,
        family,
        expiresAt,
      },
    });

    setAuthCookies(res, accessToken, refreshToken);

    const expiresIn = 15 * 60;
    const expiresAtIso = new Date(Date.now() + expiresIn * 1000).toISOString();

    res.json({
      user: { id: user.id, email: user.email, name: user.name },
      token: accessToken,
      refreshToken,
      expiresIn,
      expiresAt: expiresAtIso,
    });
  } catch (err) {
    logger.error('[Auth] Login error', {}, err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/auth/refresh (Obtain new Access Token using Refresh Token with atomic rotation)
router.post('/refresh', refreshLimiter, async (req: Request, res: Response): Promise<void> => {
  try {
    const parsed = refreshSchema.safeParse(req.body);
    const refreshToken = req.cookies?.refreshToken || (parsed.success ? parsed.data.refreshToken : null);

    if (!refreshToken) {
      res.status(401).json({ error: 'Refresh token is required' });
      return;
    }

    let payload;
    try {
      payload = verifyRefreshToken(refreshToken);
    } catch {
      res.status(401).json({ error: 'Invalid or expired refresh token' });
      return;
    }

    const hashed = hashToken(refreshToken);
    const now = new Date();

    const rotationResult = await prisma.$transaction(async (tx) => {
      const existingToken = await tx.refreshToken.findUnique({
        where: { tokenHash: hashed },
      });

      // Protection against Token Replay Attack: If token is revoked or not found, invalidate entire token family
      if (!existingToken || existingToken.isRevoked) {
        logger.warn('[Security Alert] Token replay detected! Revoking token family', { family: payload.family });
        await tx.refreshToken.updateMany({
          where: { family: payload.family },
          data: { isRevoked: true },
        });
        return { status: 'REPLAY' as const };
      }

      // Validate persisted expiry timestamp
      if (existingToken.expiresAt <= now) {
        await tx.refreshToken.updateMany({
          where: { id: existingToken.id, isRevoked: false },
          data: { isRevoked: true },
        });
        return { status: 'EXPIRED' as const };
      }

      // Atomically claim the refresh token so concurrent requests cannot rotate the same token twice
      const claimed = await tx.refreshToken.updateMany({
        where: {
          id: existingToken.id,
          isRevoked: false,
          expiresAt: { gt: now },
        },
        data: { isRevoked: true },
      });

      if (claimed.count === 0) {
        logger.warn('[Security Alert] Concurrent refresh token reuse detected! Revoking token family', {
          family: payload.family,
        });
        await tx.refreshToken.updateMany({
          where: { family: payload.family },
          data: { isRevoked: true },
        });
        return { status: 'REPLAY' as const };
      }

      const user = await tx.user.findUnique({ where: { id: payload.userId } });
      if (!user) {
        return { status: 'USER_MISSING' as const };
      }

      const newTokenId = uuidv4();
      const newAccessToken = signAccessToken({ userId: user.id, email: user.email });
      const newRefreshToken = signRefreshToken({
        userId: user.id,
        email: user.email,
        family: payload.family,
        tokenId: newTokenId,
      });

      const newHashed = hashToken(newRefreshToken);
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

      await tx.refreshToken.create({
        data: {
          userId: user.id,
          tokenHash: newHashed,
          family: payload.family,
          expiresAt,
        },
      });

      return {
        status: 'OK' as const,
        user,
        newAccessToken,
        newRefreshToken,
      };
    });

    if (rotationResult.status === 'REPLAY') {
      clearAuthCookies(res);
      res.status(401).json({ error: 'Token reuse detected. Session revoked.' });
      return;
    }

    if (rotationResult.status === 'EXPIRED') {
      clearAuthCookies(res);
      res.status(401).json({ error: 'Invalid or expired refresh token' });
      return;
    }

    if (rotationResult.status === 'USER_MISSING') {
      res.status(401).json({ error: 'User session invalid' });
      return;
    }

    const { user, newAccessToken, newRefreshToken } = rotationResult;
    setAuthCookies(res, newAccessToken, newRefreshToken);

    const expiresIn = 15 * 60;
    const expiresAtIso = new Date(Date.now() + expiresIn * 1000).toISOString();

    res.json({
      user: { id: user.id, email: user.email, name: user.name },
      token: newAccessToken,
      refreshToken: newRefreshToken,
      expiresIn,
      expiresAt: expiresAtIso,
    });
  } catch (err) {
    logger.error('[Auth] Refresh error', {}, err);
    res.status(500).json({ error: 'Failed to refresh token session' });
  }
});

// POST /api/auth/logout
router.post('/logout', refreshLimiter, async (req: Request, res: Response): Promise<void> => {
  try {
    const refreshToken = req.cookies?.refreshToken || req.body?.refreshToken;
    if (refreshToken) {
      const hashed = hashToken(refreshToken);
      await prisma.refreshToken
        .updateMany({
          where: { tokenHash: hashed },
          data: { isRevoked: true },
        })
        .catch(() => {});
    }
  } catch {
    /* ignore */
  }

  clearAuthCookies(res);
  res.json({ message: 'Logged out successfully' });
});

// POST /api/auth/logout-all (Revoke all active refresh-token families for the authenticated user)
router.post(
  '/logout-all',
  refreshLimiter,
  authMiddleware,
  async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const result = await prisma.refreshToken.updateMany({
        where: { userId: req.user!.userId, isRevoked: false },
        data: { isRevoked: true },
      });

      clearAuthCookies(res);
      res.json({
        message: 'All sessions revoked successfully',
        revokedCount: result.count,
      });
    } catch (err) {
      logger.error('[Auth] Logout-all error', { userId: req.user?.userId }, err);
      res.status(500).json({ error: 'Failed to revoke sessions' });
    }
  }
);

// POST /api/auth/change-password (Change password and revoke all active sessions)
router.post(
  '/change-password',
  strictAuthLimiter,
  authMiddleware,
  async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const parsed = changePasswordSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
        return;
      }

      const { currentPassword, newPassword } = parsed.data;
      const userId = req.user!.userId;

      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (!user) {
        res.status(404).json({ error: 'User not found' });
        return;
      }

      const valid = await comparePassword(currentPassword, user.passwordHash);
      if (!valid) {
        res.status(401).json({ error: 'Current password is incorrect' });
        return;
      }

      const newPasswordHash = await hashPassword(newPassword);

      await prisma.$transaction([
        prisma.user.update({
          where: { id: userId },
          data: { passwordHash: newPasswordHash },
        }),
        prisma.refreshToken.updateMany({
          where: { userId, isRevoked: false },
          data: { isRevoked: true },
        }),
      ]);

      clearAuthCookies(res);
      logger.info('[Auth] Password changed and active sessions revoked', { userId });
      res.json({ message: 'Password changed successfully. Please sign in again.' });
    } catch (err) {
      logger.error('[Auth] Change password error', { userId: req.user?.userId }, err);
      res.status(500).json({ error: 'Failed to change password' });
    }
  }
);

// GET /api/auth/me (protected)
router.get('/me', sessionReadLimiter, authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.userId },
      select: { id: true, email: true, name: true, createdAt: true },
    });
    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    res.json({ user });
  } catch (err) {
    logger.error('[Auth] Me error', {}, err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
