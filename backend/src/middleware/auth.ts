import { Request, Response, NextFunction } from 'express';
import { verifyToken } from '../utils/jwt';

export interface AuthRequest extends Request {
  user?: { userId: string; email: string };
}

function createAuthMiddleware(allowQueryToken: boolean) {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    try {
      const bearerToken = req.headers.authorization?.startsWith('Bearer ')
        ? req.headers.authorization.slice(7)
        : null;

      const queryToken =
        allowQueryToken && typeof req.query?.token === 'string' ? req.query.token : null;

      const token = req.cookies?.token || bearerToken || queryToken;

      if (!token) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }

      const payload = verifyToken(token);
      req.user = { userId: payload.userId, email: payload.email };
      next();
    } catch {
      res.status(401).json({ error: 'Invalid or expired token' });
    }
  };
}

/**
 * Standard API authentication middleware (HTTP-only cookie or Authorization Bearer header).
 */
export const authMiddleware = createAuthMiddleware(false);

/**
 * SSE-only authentication middleware allowing `?token=` query fallback for browser EventSource.
 */
export const sseAuthMiddleware = createAuthMiddleware(true);
