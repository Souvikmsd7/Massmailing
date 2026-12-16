import jwt from 'jsonwebtoken';
import crypto from 'crypto';

const ACCESS_TOKEN_EXPIRES_IN = '15m'; // 15 minutes
const REFRESH_TOKEN_EXPIRES_IN = '7d'; // 7 days
const MIN_SECRET_LENGTH = 32;

const KNOWN_WEAK_SECRETS = new Set([
  'change-this-secret-in-production',
  'change-this-to-a-long-random-secret-in-production',
  'change-this-to-a-long-random-access-secret-in-production',
  'change-this-to-a-different-long-random-refresh-secret',
  'secret',
  'jwt_secret',
  'your-jwt-secret',
  'default-secret',
]);

// Ephemeral per-process secrets used ONLY when NODE_ENV === 'test' and env vars are unset.
let testAccessSecret: string | null = null;
let testRefreshSecret: string | null = null;

function isWeakSecret(secret: string): boolean {
  const trimmed = secret.trim();
  const lower = trimmed.toLowerCase();
  if (KNOWN_WEAK_SECRETS.has(lower)) return true;
  if (lower.startsWith('change-this-')) return true;
  if (lower.includes('placeholder') || lower.includes('replace-with-')) return true;
  if (trimmed.length < MIN_SECRET_LENGTH) return true;
  if (new Set(trimmed).size < 4) return true;
  return false;
}

function getAccessSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();
  if (secret) {
    if (process.env.NODE_ENV === 'production' && isWeakSecret(secret)) {
      throw new Error(
        `JWT_SECRET must be at least ${MIN_SECRET_LENGTH} characters and must not be a placeholder value in production`
      );
    }
    return secret;
  }

  if (process.env.NODE_ENV === 'test') {
    if (!testAccessSecret) {
      testAccessSecret = crypto.randomBytes(32).toString('hex');
    }
    return testAccessSecret;
  }

  throw new Error('JWT_SECRET environment variable is required');
}

function getRefreshSecret(): string {
  const refreshSecret = process.env.JWT_REFRESH_SECRET?.trim();
  const accessSecret = getAccessSecret();

  if (refreshSecret) {
    if (refreshSecret === accessSecret) {
      throw new Error('JWT_REFRESH_SECRET must be distinct from JWT_SECRET');
    }
    if (process.env.NODE_ENV === 'production' && isWeakSecret(refreshSecret)) {
      throw new Error(
        `JWT_REFRESH_SECRET must be at least ${MIN_SECRET_LENGTH} characters and must not be a placeholder value in production`
      );
    }
    return refreshSecret;
  }

  if (process.env.NODE_ENV === 'test') {
    if (!testRefreshSecret) {
      testRefreshSecret = crypto.randomBytes(32).toString('hex');
    }
    return testRefreshSecret;
  }

  throw new Error('JWT_REFRESH_SECRET environment variable is required and must differ from JWT_SECRET');
}

/**
 * Validate JWT configuration at server startup (fail fast if missing or weak).
 */
export function validateJwtConfig(): void {
  getAccessSecret();
  getRefreshSecret();
}

export interface JwtPayload {
  userId: string;
  email: string;
}

export interface RefreshJwtPayload extends JwtPayload {
  family: string;
  tokenId: string;
}

export interface SignedTokens {
  token: string;
  refreshToken: string;
  family: string;
  expiresIn: number; // seconds (900s = 15m)
  expiresAt: string; // ISO date string
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function signAccessToken(payload: JwtPayload): string {
  return jwt.sign(payload, getAccessSecret(), { expiresIn: ACCESS_TOKEN_EXPIRES_IN });
}

export function signRefreshToken(payload: RefreshJwtPayload): string {
  return jwt.sign(payload, getRefreshSecret(), { expiresIn: REFRESH_TOKEN_EXPIRES_IN });
}

export function verifyToken(token: string): JwtPayload {
  return jwt.verify(token, getAccessSecret()) as JwtPayload;
}

export function verifyRefreshToken(token: string): RefreshJwtPayload {
  return jwt.verify(token, getRefreshSecret()) as RefreshJwtPayload;
}
