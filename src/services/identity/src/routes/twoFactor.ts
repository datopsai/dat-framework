// ============================================================================
// Two-Factor Authentication (TOTP) Routes
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import * as crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import { DATError, ErrorCodes } from '../middleware/errorHandler.js';
import { getSessionKey, deleteSessionKey, setSessionKey, setUserSession, sessionRedis } from './auth.js';
import { setSecureSessionCookie, clearSecureSessionCookie, getClientIP } from '../middleware/security.js';
import { securityEventService } from '../services/securityEvents.js';
import { generateAPIKey, hashAPIKey } from '@dat/crypto';
import { resolvePermissions, SYSTEM_ROLES } from '@dat/identity-common';
import { prisma } from '../lib/prisma.js';

const router = Router();

// ============================================================================
// Constants
// ============================================================================

const TOTP_DIGITS = 6;
const TOTP_PERIOD = 30; // seconds
const TOTP_WINDOW = 1; // ±1 period tolerance
const BACKUP_CODE_COUNT = 10;
const BACKUP_CODE_LENGTH = 8;
const TOTP_SETUP_TTL = 600; // 10 minutes
const CHALLENGE_TTL = 300;  // 5 minutes
const SESSION_TTL_SECONDS = 24 * 60 * 60; // 24 hours

const TOTP_ENCRYPTION_KEY = process.env.TOTP_ENCRYPTION_KEY || crypto.randomBytes(32).toString('hex');

// ============================================================================
// TOTP Implementation (pure crypto, no external TOTP library needed)
// ============================================================================

/**
 * Generate a random base32 secret for TOTP
 */
function generateTOTPSecret(): string {
  const bytes = crypto.randomBytes(32); // 256-bit entropy (upgraded from 160-bit)
  return base32Encode(bytes);
}

/**
 * Base32 encoding (RFC 4648)
 */
function base32Encode(buffer: Buffer): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let result = '';
  let bits = 0;
  let value = 0;

  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      result += alphabet[(value >>> (bits - 5)) & 0x1f];
      bits -= 5;
    }
  }

  if (bits > 0) {
    result += alphabet[(value << (5 - bits)) & 0x1f];
  }

  return result;
}

/**
 * Base32 decoding
 */
function base32Decode(encoded: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const cleanInput = encoded.replace(/=+$/, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const output: number[] = [];

  for (const char of cleanInput) {
    const index = alphabet.indexOf(char);
    if (index === -1) continue;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return Buffer.from(output);
}

/**
 * Generate HOTP value
 */
function generateHOTP(secret: Buffer, counter: bigint): string {
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(counter);

  const hmac = crypto.createHmac('sha256', secret);
  hmac.update(counterBuffer);
  const hash = hmac.digest();

  const offset = hash[hash.length - 1] & 0x0f;
  const code = (
    ((hash[offset] & 0x7f) << 24) |
    ((hash[offset + 1] & 0xff) << 16) |
    ((hash[offset + 2] & 0xff) << 8) |
    (hash[offset + 3] & 0xff)
  ) % Math.pow(10, TOTP_DIGITS);

  return code.toString().padStart(TOTP_DIGITS, '0');
}

/**
 * Generate current TOTP value
 */
function generateTOTP(secret: string): string {
  const secretBuffer = base32Decode(secret);
  const counter = BigInt(Math.floor(Date.now() / 1000 / TOTP_PERIOD));
  return generateHOTP(secretBuffer, counter);
}

/**
 * Verify a TOTP code (with window tolerance)
 */
function verifyTOTP(secret: string, code: string): boolean {
  const secretBuffer = base32Decode(secret);
  const currentCounter = BigInt(Math.floor(Date.now() / 1000 / TOTP_PERIOD));

  for (let i = -TOTP_WINDOW; i <= TOTP_WINDOW; i++) {
    const counter = currentCounter + BigInt(i);
    const expected = generateHOTP(secretBuffer, counter);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(code.padStart(TOTP_DIGITS, '0')))) {
      return true;
    }
  }
  return false;
}

/**
 * Generate otpauth:// URI for QR code
 */
function generateOtpauthURI(email: string, secret: string): string {
  const issuer = encodeURIComponent('DAT Platform');
  const account = encodeURIComponent(email);
  return `otpauth://totp/${issuer}:${account}?secret=${secret}&issuer=${issuer}&algorithm=SHA256&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD}`;
}

// ============================================================================
// Encryption helpers (for TOTP secret at rest)
// ============================================================================

function encryptSecret(plaintext: string): string {
  const key = Buffer.from(TOTP_ENCRYPTION_KEY, 'hex').subarray(0, 32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return iv.toString('hex') + ':' + encrypted.toString('hex') + ':' + tag.toString('hex');
}

function decryptSecret(ciphertext: string): string {
  const parts = ciphertext.split(':');
  if (parts.length !== 3) throw new Error('Invalid encrypted data format');
  const key = Buffer.from(TOTP_ENCRYPTION_KEY, 'hex').subarray(0, 32);
  const iv = Buffer.from(parts[0], 'hex');
  const encrypted = Buffer.from(parts[1], 'hex');
  const tag = Buffer.from(parts[2], 'hex');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return decipher.update(encrypted) + decipher.final('utf8');
}

// ============================================================================
// Backup code helpers
// ============================================================================

function generateBackupCodes(): string[] {
  const codes: string[] = [];
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < BACKUP_CODE_COUNT; i++) {
    let code = '';
    const bytes = crypto.randomBytes(BACKUP_CODE_LENGTH);
    for (let j = 0; j < BACKUP_CODE_LENGTH; j++) {
      code += chars[bytes[j] % chars.length];
    }
    // Format as xxxx-xxxx for readability
    codes.push(code.substring(0, 4) + '-' + code.substring(4));
  }
  return codes;
}

function hashBackupCode(code: string): string {
  return crypto.createHash('sha256').update(code.replace(/-/g, '').toLowerCase()).digest('hex');
}

// ============================================================================
// Auth helper — resolve user from session
// ============================================================================

async function getUserFromSession(req: Request): Promise<{ userId: string; keyHash: string }> {
  // Check httpOnly cookie first, then Authorization header
  let apiKey: string | undefined;
  const cookieKey = req.cookies?.dat_api_key;
  if (cookieKey && typeof cookieKey === 'string' && cookieKey.startsWith('dat_')) {
    apiKey = cookieKey;
  } else {
    const authHeader = req.get('Authorization');
    if (authHeader && authHeader.startsWith('Bearer dat_')) {
      apiKey = authHeader.substring(7);
    }
  }

  if (!apiKey) {
    throw new DATError(ErrorCodes.UNAUTHORIZED, 'Authentication required', 401);
  }

  // hashAPIKey imported at top level
  const keyHash = hashAPIKey(apiKey);

  const sessionData = await getSessionKey(keyHash);
  if (!sessionData) {
    throw new DATError(ErrorCodes.UNAUTHORIZED, 'Invalid or expired session', 401);
  }

  return { userId: sessionData.userId, keyHash };
}

// ============================================================================
// Challenge token (ties 2FA verify to a successful password check)
// ============================================================================

async function generateChallengeToken(userId: string): Promise<string> {
  const token = crypto.randomBytes(32).toString('hex');
  await sessionRedis.setex(`2fa_challenge:${token}`, CHALLENGE_TTL, userId);
  return token;
}

async function validateChallengeToken(token: string): Promise<string | null> {
  const key = `2fa_challenge:${token}`;
  const userId = await sessionRedis.get(key);
  if (userId) {
    await sessionRedis.del(key); // single-use
  }
  return userId;
}

// ============================================================================
// Rate limiter for 2FA verification
// ============================================================================

const twoFactorRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many verification attempts. Try again later.' } },
  standardHeaders: true,
  legacyHeaders: false,
});

// ============================================================================
// Validation Schemas
// ============================================================================

const VerifyCodeSchema = z.object({
  code: z.string().min(1).max(20),
});

const VerifyLoginSchema = z.object({
  userId: z.string().uuid(),
  challengeToken: z.string().min(1),
  code: z.string().min(1).max(20),
});

const DisableSchema = z.object({
  password: z.string().min(1),
  code: z.string().min(1).max(20),
});

// ============================================================================
// Routes
// ============================================================================

/**
 * POST /api/v1/auth/2fa/setup
 * Generate TOTP secret and QR code URI (requires authentication)
 */
router.post(
  '/setup',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { userId } = await getUserFromSession(req);

      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (!user) {
        throw new DATError(ErrorCodes.UNAUTHORIZED, 'User not found', 404);
      }

      if (user.totpEnabled) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          'Two-factor authentication is already enabled. Disable it first to set up a new device.',
          400
        );
      }

      // Generate secret
      const secret = generateTOTPSecret();
      const otpauthUri = generateOtpauthURI(user.email, secret);

      // Store temporarily in Redis (not committed until verify-setup)
      await sessionRedis.setex(`totp_setup:${userId}`, TOTP_SETUP_TTL, secret);

      res.json({
        success: true,
        data: {
          otpauthUri,
          manualEntryKey: secret,
          expiresIn: TOTP_SETUP_TTL,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/auth/2fa/verify-setup
 * Confirm 2FA setup by verifying first TOTP code (requires authentication)
 */
router.post(
  '/verify-setup',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { userId } = await getUserFromSession(req);
      const input = VerifyCodeSchema.parse(req.body);

      // Retrieve pending secret from Redis
      const secret = await sessionRedis.get(`totp_setup:${userId}`);
      if (!secret) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          'No pending 2FA setup found. Please start the setup process again.',
          400
        );
      }

      // Verify the code
      if (!verifyTOTP(secret, input.code)) {
        throw new DATError(ErrorCodes.TOTP_INVALID, 'Invalid verification code. Please try again.', 400);
      }

      // Generate backup codes
      const backupCodes = generateBackupCodes();
      const hashedCodes = backupCodes.map(hashBackupCode);

      // Encrypt and save the TOTP secret
      const encryptedSecret = encryptSecret(secret);

      await prisma.user.update({
        where: { id: userId },
        data: {
          totpSecret: encryptedSecret,
          totpEnabled: true,
          totpBackupCodes: hashedCodes,
        },
      });

      // Clean up Redis
      await sessionRedis.del(`totp_setup:${userId}`);

      securityEventService.logEvent({
        userId,
        eventType: '2fa_enabled',
        severity: 'info',
        ipAddress: getClientIP(req),
        userAgent: req.get('user-agent'),
      }).catch(() => {});

      res.json({
        success: true,
        data: {
          message: 'Two-factor authentication has been enabled.',
          backupCodes, // Shown to user once — they must save these
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/auth/2fa/verify
 * Verify TOTP code during login flow (unauthenticated — uses challenge token)
 */
router.post(
  '/verify',
  twoFactorRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = VerifyLoginSchema.parse(req.body);

      // Validate challenge token (ties this to a successful password check)
      const tokenUserId = await validateChallengeToken(input.challengeToken);
      if (!tokenUserId || tokenUserId !== input.userId) {
        throw new DATError(
          ErrorCodes.UNAUTHORIZED,
          'Invalid or expired verification session. Please log in again.',
          401
        );
      }

      // Load user with organization
      const user = await prisma.user.findUnique({
        where: { id: input.userId },
        include: { organization: true },
      });

      if (!user || !user.totpEnabled || !user.totpSecret) {
        throw new DATError(ErrorCodes.UNAUTHORIZED, 'Invalid verification request', 401);
      }

      // Defense-in-depth: re-check account status (may have changed since challenge was issued)
      if ((user as any).accountStatus === 'pending') {
        return res.status(403).json({
          success: false,
          error: {
            code: 'ACCOUNT_PENDING',
            message: 'Your account is pending approval. You will be notified once an administrator reviews your registration.',
          },
        });
      }
      if ((user as any).accountStatus === 'rejected') {
        return res.status(403).json({
          success: false,
          error: {
            code: 'ACCOUNT_REJECTED',
            message: 'Your registration was not approved. Please contact support for more information.',
          },
        });
      }

      // Decrypt the TOTP secret
      const secret = decryptSecret(user.totpSecret);

      // Check if code is a TOTP code
      let isValid = verifyTOTP(secret, input.code);

      // If not a TOTP code, check backup codes
      if (!isValid) {
        const codeHash = hashBackupCode(input.code);
        const backupIndex = user.totpBackupCodes.findIndex(
          stored => crypto.timingSafeEqual(Buffer.from(stored), Buffer.from(codeHash))
        );

        if (backupIndex !== -1) {
          isValid = true;
          // Remove used backup code (single-use)
          const updatedCodes = [...user.totpBackupCodes];
          updatedCodes.splice(backupIndex, 1);
          await prisma.user.update({
            where: { id: user.id },
            data: { totpBackupCodes: updatedCodes },
          });
        }
      }

      if (!isValid) {
        securityEventService.logEvent({
          userId: input.userId,
          eventType: '2fa_failed',
          severity: 'warning',
          ipAddress: getClientIP(req),
          userAgent: req.get('user-agent'),
          details: { reason: 'invalid_code' },
        }).catch(() => {});
        throw new DATError(ErrorCodes.TOTP_INVALID, 'Invalid verification code', 401);
      }

      // ── Create full session (same as login success path) ────────────
      await prisma.user.update({
        where: { id: user.id },
        data: { lastLoginAt: new Date() },
      });

      const sessionToken = crypto.randomBytes(32).toString('hex');
      setSecureSessionCookie(res, 'dat_session', sessionToken);

      const sessionId = crypto.randomBytes(32).toString('hex');
      setSecureSessionCookie(res, 'sessionId', sessionId);

      // generateAPIKey, hashAPIKey imported at top level
      const sessionApiKey = generateAPIKey();
      const sessionApiKeyHash = hashAPIKey(sessionApiKey);

      // Resolve fine-grained permissions for user's role
      let userPermissions: string[] = [];
      if (user.organization) {
        try {
          userPermissions = await resolvePermissions(
            { redis: sessionRedis as any, prisma },
            user.organization.did,
            user.role || 'member'
          );
        } catch {
          const systemRole = SYSTEM_ROLES.find(r => r.name === (user.role || 'member'));
          userPermissions = systemRole ? [...systemRole.permissions] : [];
        }
      }

      if (user.organization) {
        await setSessionKey(sessionApiKeyHash, {
          organizationDid: user.organization.did,
          userId: user.id,
          expiresAt: new Date(Date.now() + SESSION_TTL_SECONDS * 1000),
          role: user.role,
          permissions: userPermissions,
          approvalRoles: (user as any).approvalRoles || [],
        });
      }

      await setUserSession(user.id, sessionApiKeyHash);

      // Set httpOnly cookie with session API key
      setSecureSessionCookie(res, 'dat_api_key', sessionApiKey, {
        path: '/api',
        maxAge: SESSION_TTL_SECONDS * 1000,
      });

      // Set indicator cookie
      res.cookie('dat_logged_in', '1', {
        httpOnly: false,
        secure: process.env.NODE_ENV === 'production',
        sameSite: (process.env.NODE_ENV === 'production' ? 'strict' : 'lax') as 'strict' | 'lax',
        maxAge: SESSION_TTL_SECONDS * 1000,
        path: '/',
      });

      securityEventService.logEvent({
        userId: user.id,
        email: user.email,
        eventType: 'login_success',
        severity: 'info',
        ipAddress: getClientIP(req),
        userAgent: req.get('user-agent'),
        details: { method: '2fa' },
      }).catch(() => {});

      res.json({
        success: true,
        data: {
          user: {
            id: user.id,
            email: user.email,
            firstName: user.firstName,
            lastName: user.lastName,
            role: user.role,
            permissions: userPermissions,
          },
          organization: user.organization ? {
            id: user.organization.id,
            did: user.organization.did,
            name: user.organization.name,
          } : null,
          token: sessionToken,
          apiKey: sessionApiKey,
          message: 'Login successful.',
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/auth/2fa/disable
 * Disable 2FA (requires current password + TOTP code)
 */
router.post(
  '/disable',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { userId } = await getUserFromSession(req);
      const input = DisableSchema.parse(req.body);

      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (!user) {
        throw new DATError(ErrorCodes.UNAUTHORIZED, 'User not found', 404);
      }

      if (!user.totpEnabled) {
        throw new DATError(ErrorCodes.VALIDATION_ERROR, 'Two-factor authentication is not enabled', 400);
      }

      // Verify password
      // Import from auth.ts context — use the same PBKDF2 verifier
      const storedHash = user.passwordHash;
      const parts = storedHash.split(':');
      const salt = parts[0];
      const hash = parts[1];
      const iterations = parts[2] ? parseInt(parts[2], 10) : 100000;
      const verifyHash = crypto.pbkdf2Sync(input.password, salt, iterations, 64, 'sha512').toString('hex');
      const passwordValid = crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(verifyHash));

      if (!passwordValid) {
        throw new DATError(ErrorCodes.UNAUTHORIZED, 'Incorrect password', 401);
      }

      // Verify TOTP code
      const secret = decryptSecret(user.totpSecret!);
      if (!verifyTOTP(secret, input.code)) {
        throw new DATError(ErrorCodes.TOTP_INVALID, 'Invalid verification code', 401);
      }

      // Disable 2FA
      await prisma.user.update({
        where: { id: userId },
        data: {
          totpEnabled: false,
          totpSecret: null,
          totpBackupCodes: [],
        },
      });

      securityEventService.logEvent({
        userId,
        eventType: '2fa_disabled',
        severity: 'warning',
        ipAddress: getClientIP(req),
        userAgent: req.get('user-agent'),
      }).catch(() => {});

      res.json({
        success: true,
        data: {
          message: 'Two-factor authentication has been disabled.',
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/auth/2fa/status
 * Check if 2FA is enabled for the current user
 */
router.get(
  '/status',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { userId } = await getUserFromSession(req);

      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { totpEnabled: true, totpBackupCodes: true },
      });

      res.json({
        success: true,
        data: {
          enabled: user?.totpEnabled || false,
          backupCodesRemaining: user?.totpBackupCodes?.length || 0,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

// Export the challenge token generator for use in the login route
export { generateChallengeToken };
export { router as twoFactorRoutes };
