// ============================================================================
// Authentication Routes
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import * as crypto from 'crypto';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { DATError, ErrorCodes } from '../middleware/errorHandler.js';
import { generateCSRFToken } from '../middleware/auth.js';
import { setSecureSessionCookie, clearSecureSessionCookie } from '../middleware/security.js';
import * as organizationService from '../services/organizationService.js';
import { sendVerificationEmail, sendWelcomeEmail, generateVerificationCode, sendNewRegistrationAlert, sendApprovalEmail, sendRejectionEmail } from '../services/emailService.js';
import { securityEventService } from '../services/securityEvents.js';
import { getClientIP } from '../middleware/security.js';
import { generateAPIKey, hashAPIKey } from '@dat/crypto';
import { resolvePermissions, SYSTEM_ROLES } from '@dat/identity-common';
import { generateChallengeToken } from './twoFactor.js';
import { seedSystemRoles } from '../services/roleSeeder.js';
import { prisma } from '../lib/prisma.js';
import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;

const router = Router();

// ============================================================================
// Session API Key Storage — Redis-backed (persists across container restarts)
// ============================================================================

interface SessionKeyData {
  organizationDid: string;
  userId: string;
  expiresAt: Date;
  role?: string;
  permissions?: string[];
  approvalRoles?: string[];
}

const SESSION_KEY_PREFIX = 'session:';
const SESSION_TTL_SECONDS = 24 * 60 * 60; // 24 hours

// Redis client for session storage
export const sessionRedis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
  retryStrategy: (times) => Math.min(times * 50, 2000),
  maxRetriesPerRequest: 3,
});

sessionRedis.on('error', (err) => {
  console.error('Redis session storage error:', err.message);
});

export async function setSessionKey(keyHash: string, data: SessionKeyData): Promise<void> {
  const key = `${SESSION_KEY_PREFIX}${keyHash}`;
  await sessionRedis.setex(key, SESSION_TTL_SECONDS, JSON.stringify({
    organizationDid: data.organizationDid,
    userId: data.userId,
    expiresAt: data.expiresAt.toISOString(),
    role: data.role || 'member',
    permissions: data.permissions || [],
    approvalRoles: data.approvalRoles || [],
  }));
}

export async function getSessionKey(keyHash: string): Promise<SessionKeyData | null> {
  const key = `${SESSION_KEY_PREFIX}${keyHash}`;
  const raw = await sessionRedis.get(key);
  if (!raw) return null;
  const parsed = JSON.parse(raw);
  return {
    organizationDid: parsed.organizationDid,
    userId: parsed.userId,
    expiresAt: new Date(parsed.expiresAt),
    role: parsed.role,
    permissions: parsed.permissions || [],
    approvalRoles: parsed.approvalRoles || [],
  };
}

export async function deleteSessionKey(keyHash: string): Promise<void> {
  const key = `${SESSION_KEY_PREFIX}${keyHash}`;
  await sessionRedis.del(key);
}

// ============================================================================
// Single-Session Enforcement — User → Current Session Mapping
// ============================================================================

const USER_SESSION_PREFIX = 'user_session:';

/** Store the current session key hash for a user (only one allowed at a time). */
export async function setUserSession(userId: string, keyHash: string): Promise<void> {
  const key = `${USER_SESSION_PREFIX}${userId}`;
  await sessionRedis.setex(key, SESSION_TTL_SECONDS, keyHash);
}

/** Get the current session key hash for a user. */
export async function getUserSession(userId: string): Promise<string | null> {
  const key = `${USER_SESSION_PREFIX}${userId}`;
  return sessionRedis.get(key);
}

/** Remove the user → session mapping (on logout). */
export async function deleteUserSession(userId: string): Promise<void> {
  const key = `${USER_SESSION_PREFIX}${userId}`;
  await sessionRedis.del(key);
}

// ============================================================================
// Rate Limiting for Authentication Endpoints (SECURITY FIX)
// ============================================================================

// Strict rate limiting for login attempts - prevent brute force
const loginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5, // 5 attempts per 15 minutes
  message: {
    success: false,
    error: {
      code: 'RATE_LIMIT_EXCEEDED',
      message: 'Too many login attempts. Please try again in 15 minutes.',
    },
  },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    // Rate limit by IP and email combination to prevent enumeration
    const email = req.body?.email || '';
    return `${ipKeyGenerator(req.ip!)}-${email.toLowerCase()}`;
  },
});

// Moderate rate limiting for signup
const signupRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 5, // 5 signups per hour per IP
  message: {
    success: false,
    error: {
      code: 'RATE_LIMIT_EXCEEDED',
      message: 'Too many signup attempts. Please try again later.',
    },
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Rate limiting for API key verification
const verifyKeyRateLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, // 5 minutes
  max: 20, // 20 attempts per 5 minutes
  message: {
    success: false,
    error: {
      code: 'RATE_LIMIT_EXCEEDED',
      message: 'Too many verification attempts. Please try again later.',
    },
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Rate limiting for email verification attempts
const emailVerifyRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // 10 attempts per 15 minutes
  message: {
    success: false,
    error: {
      code: 'RATE_LIMIT_EXCEEDED',
      message: 'Too many verification attempts. Please try again later.',
    },
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Rate limiting for resend verification email
const resendVerificationRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 3, // 3 resend attempts per hour
  message: {
    success: false,
    error: {
      code: 'RATE_LIMIT_EXCEEDED',
      message: 'Too many resend attempts. Please try again later.',
    },
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// ============================================================================
// Email & Organization Validation Helpers
// ============================================================================

// Blocked disposable email domains
const BLOCKED_EMAIL_DOMAINS = new Set([
  'mailinator.com', 'guerrillamail.com', 'tempmail.com', 'throwaway.email',
  'yopmail.com', 'maildrop.cc', 'dispostable.com', 'sharklasers.com',
  'guerrillamailblock.com', 'grr.la', 'tempmail.net', 'temp-mail.org',
  '10minutemail.com', 'trashmail.com', 'fakeinbox.com', 'mailnesia.com',
  'getnada.com', 'tempail.com', 'disposableemailaddresses.emailmiser.com',
]);

function isDisposableEmail(email: string): boolean {
  const domain = email.split('@')[1]?.toLowerCase();
  return BLOCKED_EMAIL_DOMAINS.has(domain);
}

function isWorkEmail(email: string): boolean {
  const freeEmailDomains = new Set([
    'gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'aol.com',
    'icloud.com', 'mail.com', 'protonmail.com', 'zoho.com', 'yandex.com',
    'live.com', 'msn.com', 'me.com', 'inbox.com', 'gmx.com',
  ]);
  const domain = email.split('@')[1]?.toLowerCase();
  return !freeEmailDomains.has(domain);
}

function getEmailDomain(email: string): string {
  return email.split('@')[1]?.toLowerCase() || '';
}

// Token expiry duration: 24 hours
const VERIFICATION_TOKEN_EXPIRY_MS = 24 * 60 * 60 * 1000;

// ============================================================================
// Account Lockout Tracking (SECURITY FIX)
// ============================================================================

interface LoginAttempt {
  attempts: number;
  lastAttempt: Date;
  lockedUntil?: Date;
}

const loginAttempts = new Map<string, LoginAttempt>();
const MAX_LOGIN_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 30 * 60 * 1000; // 30 minutes

function checkAccountLockout(email: string): void {
  const key = email.toLowerCase();
  const attempt = loginAttempts.get(key);

  if (attempt?.lockedUntil) {
    if (new Date() < attempt.lockedUntil) {
      const minutesLeft = Math.ceil((attempt.lockedUntil.getTime() - Date.now()) / 60000);
      throw new DATError(
        ErrorCodes.UNAUTHORIZED,
        `Account temporarily locked. Please try again in ${minutesLeft} minutes.`,
        429
      );
    } else {
      // Lockout expired, reset
      loginAttempts.delete(key);
    }
  }
}

function recordFailedLogin(email: string): boolean {
  const key = email.toLowerCase();
  const attempt = loginAttempts.get(key) || { attempts: 0, lastAttempt: new Date() };

  attempt.attempts++;
  attempt.lastAttempt = new Date();

  if (attempt.attempts >= MAX_LOGIN_ATTEMPTS) {
    attempt.lockedUntil = new Date(Date.now() + LOCKOUT_DURATION_MS);
    loginAttempts.set(key, attempt);
    return true; // lockout triggered
  }

  loginAttempts.set(key, attempt);
  return false;
}

function clearFailedLogins(email: string): void {
  loginAttempts.delete(email.toLowerCase());
}

// ============================================================================
// Validation Schemas
// ============================================================================

/** Reusable strong-password validator for signup & change-password. */
function strongPasswordField() {
  return z.string()
    .min(8, 'Password must be at least 8 characters')
    .max(128, 'Password must be at most 128 characters')
    .refine(pw => /[a-z]/.test(pw), { message: 'Password must contain at least one lowercase letter' })
    .refine(pw => /[A-Z]/.test(pw), { message: 'Password must contain at least one uppercase letter' })
    .refine(pw => /[0-9]/.test(pw), { message: 'Password must contain at least one number' })
    .refine(pw => /[^a-zA-Z0-9]/.test(pw), { message: 'Password must contain at least one special character' });
}

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6), // Keep lenient for existing users with older passwords
});

const SignupSchema = z.object({
  email: z.string().email(),
  password: strongPasswordField(),
  firstName: z.string().min(1).max(100),
  lastName: z.string().min(1).max(100),
  organizationName: z.string().max(200).optional().default(''),
  accountType: z.enum(['individual', 'organization']).optional().default('organization'),
  marketingOptIn: z.boolean().optional().default(false),
});

const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: strongPasswordField(),
});

// ============================================================================
// Helper Functions
// ============================================================================

// SECURITY FIX: Increased iterations from 100k to 600k (OWASP recommendation for 2024)
const PBKDF2_ITERATIONS = 600000;
const PBKDF2_KEY_LENGTH = 64;
const PBKDF2_DIGEST = 'sha512';

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(32).toString('hex'); // Increased salt size
  const hash = crypto.pbkdf2Sync(
    password,
    salt,
    PBKDF2_ITERATIONS,
    PBKDF2_KEY_LENGTH,
    PBKDF2_DIGEST
  ).toString('hex');
  return `${salt}:${hash}:${PBKDF2_ITERATIONS}`; // Store iterations for future-proofing
}

function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  const salt = parts[0];
  const hash = parts[1];
  // Support both old (2 parts) and new (3 parts) formats
  const iterations = parts[2] ? parseInt(parts[2], 10) : 100000;

  const verifyHash = crypto.pbkdf2Sync(
    password,
    salt,
    iterations,
    PBKDF2_KEY_LENGTH,
    PBKDF2_DIGEST
  ).toString('hex');

  // Constant-time comparison to prevent timing attacks
  return crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(verifyHash));
}

// ============================================================================
// Password History (prevents reuse of last N passwords)
// ============================================================================

const PASSWORD_HISTORY_SIZE = 5;

async function isPasswordInHistory(userId: string, newPassword: string): Promise<boolean> {
  const history = await prisma.passwordHistory.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: PASSWORD_HISTORY_SIZE,
  });

  for (const entry of history) {
    if (verifyPassword(newPassword, entry.passwordHash)) {
      return true;
    }
  }
  return false;
}

async function addToPasswordHistory(userId: string, passwordHash: string): Promise<void> {
  await prisma.passwordHistory.create({
    data: { userId, passwordHash },
  });

  // Prune entries beyond the history limit
  const allHistory = await prisma.passwordHistory.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  });

  if (allHistory.length > PASSWORD_HISTORY_SIZE) {
    const idsToDelete = allHistory.slice(PASSWORD_HISTORY_SIZE).map(h => h.id);
    await prisma.passwordHistory.deleteMany({
      where: { id: { in: idsToDelete } },
    });
  }
}

// ============================================================================
// Routes
// ============================================================================

/**
 * POST /api/v1/auth/signup
 * Register a new user and organization
 * Now requires email verification before account is fully active
 */
router.post(
  '/signup',
  signupRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = SignupSchema.parse(req.body);

      // ---- Email Validation ----

      // Block disposable email addresses
      if (isDisposableEmail(input.email)) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          'Disposable email addresses are not allowed. Please use your work email.',
          400
        );
      }

      // Warn if using free email (not a hard block, but noted)
      const emailDomain = getEmailDomain(input.email);
      const usingWorkEmail = isWorkEmail(input.email);

      // ---- Organization Name ----

      const isIndividual = input.accountType === 'individual';
      let orgName: string;

      if (isIndividual) {
        // Auto-generate personal workspace name
        orgName = `${input.firstName.trim()} ${input.lastName.trim()}'s Workspace`;
      } else {
        // Organization signup — validate org name
        const orgNameTrimmed = (input.organizationName || '').trim();
        if (orgNameTrimmed.length < 2) {
          throw new DATError(
            ErrorCodes.VALIDATION_ERROR,
            'Organization name must be at least 2 characters',
            400
          );
        }

        // Block obviously fake organization names
        const blockedOrgNames = ['test', 'asdf', 'xxx', 'aaa', 'bbb', 'none', 'n/a', 'na', '-'];
        if (blockedOrgNames.includes(orgNameTrimmed.toLowerCase())) {
          throw new DATError(
            ErrorCodes.VALIDATION_ERROR,
            'Please enter a valid organization name',
            400
          );
        }

        orgName = orgNameTrimmed;
      }

      // Check if email already exists
      const existingUser = await prisma.user.findUnique({
        where: { email: input.email },
      });

      if (existingUser) {
        // If user exists but email not verified and token expired, allow re-registration
        if (!existingUser.emailVerified && existingUser.verificationTokenExpiry &&
            existingUser.verificationTokenExpiry < new Date()) {
          // Delete the old unverified user and their organization
          if (existingUser.organizationId) {
            // Delete organization's agents first (if any)
            await prisma.agent.deleteMany({
              where: { providerOrgDid: (await prisma.organization.findUnique({ where: { id: existingUser.organizationId } }))?.did || '' },
            });
            await prisma.user.delete({ where: { id: existingUser.id } });
            await prisma.organization.delete({ where: { id: existingUser.organizationId } }).catch(() => {});
          } else {
            await prisma.user.delete({ where: { id: existingUser.id } });
          }
        } else if (!existingUser.emailVerified) {
          // User exists, not verified, token still valid - tell them to check email
          throw new DATError(
            ErrorCodes.VALIDATION_ERROR,
            'This email is already registered and pending verification. Please check your email for the verification code, or request a new one.',
            400
          );
        } else {
          throw new DATError(
            ErrorCodes.VALIDATION_ERROR,
            'Email already registered',
            400
          );
        }
      }

      // Create organization first
      const orgResult = await organizationService.registerOrganization({
        name: orgName,
        contactEmail: input.email,
      });

      // Seed system roles (admin/member/viewer) for new org
      await seedSystemRoles(prisma, orgResult.organization.did);

      // Generate verification token
      const verificationToken = crypto.randomBytes(32).toString('hex');
      const verificationTokenExpiry = new Date(Date.now() + VERIFICATION_TOKEN_EXPIRY_MS);

      // Create user with hashed password (emailVerified = false by default)
      const passwordHash = hashPassword(input.password);
      const user = await prisma.user.create({
        data: {
          email: input.email,
          passwordHash,
          firstName: input.firstName,
          lastName: input.lastName,
          organizationId: orgResult.organization.id,
          role: 'admin',
          isOrgCreator: true,
          emailVerified: false,
          verificationToken,
          verificationTokenExpiry,
          marketingOptIn: input.marketingOptIn,
        },
      });

      // Seed initial password into history (prevents immediate reuse after first change)
      await addToPasswordHistory(user.id, passwordHash);

      // Send verification email
      await sendVerificationEmail(input.email, input.firstName, verificationToken);

      res.status(201).json({
        success: true,
        data: {
          user: {
            id: user.id,
            email: user.email,
            firstName: user.firstName,
            lastName: user.lastName,
            role: user.role,
            emailVerified: false,
          },
          organization: {
            id: orgResult.organization.id,
            did: orgResult.organization.did,
            name: orgResult.organization.name,
          },
          emailDomain,
          isWorkEmail: usingWorkEmail,
          requiresVerification: true,
          message: 'Account created! Please check your email for a verification code to activate your account.',
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/auth/login
 * Authenticate user with email and password
 */
router.post(
  '/login',
  loginRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = LoginSchema.parse(req.body);

      // SECURITY: Check account lockout status
      checkAccountLockout(input.email);

      // Find user by email
      const user = await prisma.user.findUnique({
        where: { email: input.email },
        include: {
          organization: true,
        },
      });

      if (!user) {
        // SECURITY: Record failed attempt even for non-existent users (prevent enumeration)
        const locked = recordFailedLogin(input.email);
        securityEventService.logEvent({
          email: input.email,
          eventType: 'login_failed',
          severity: 'warning',
          ipAddress: getClientIP(req),
          userAgent: req.get('user-agent'),
          details: { reason: 'user_not_found' },
        }).catch(() => {});
        if (locked) {
          securityEventService.logEvent({
            email: input.email,
            eventType: 'account_locked',
            severity: 'critical',
            ipAddress: getClientIP(req),
            userAgent: req.get('user-agent'),
            details: { lockoutMinutes: LOCKOUT_DURATION_MS / 60000 },
          }).catch(() => {});
        }
        throw new DATError(
          ErrorCodes.UNAUTHORIZED,
          'Invalid email or password',
          401
        );
      }

      // SAML SSO enforcement check: if org enforces SSO, block password login for SAML users
      if (user.organization && (user as any).authMethod === 'saml') {
        // Check if org has enforceSSO enabled
        const samlConfig = await prisma.samlConfig.findUnique({
          where: { organizationId: user.organization.id },
          select: { enforceSSO: true, enabled: true, idpType: true },
        });
        if (samlConfig?.enabled && samlConfig?.enforceSSO) {
          return res.status(403).json({
            success: false,
            error: {
              code: 'SSO_REQUIRED',
              message: 'This account requires SSO login. Please use the SSO button.',
              ssoEnabled: true,
              idpType: samlConfig.idpType,
            },
          });
        }
      }

      // Verify password
      if (!verifyPassword(input.password, user.passwordHash)) {
        // SECURITY: Record failed login attempt
        const locked = recordFailedLogin(input.email);
        securityEventService.logEvent({
          userId: user.id,
          email: input.email,
          eventType: 'login_failed',
          severity: 'warning',
          ipAddress: getClientIP(req),
          userAgent: req.get('user-agent'),
          details: { reason: 'invalid_password' },
        }).catch(() => {});
        if (locked) {
          securityEventService.logEvent({
            userId: user.id,
            email: input.email,
            eventType: 'account_locked',
            severity: 'critical',
            ipAddress: getClientIP(req),
            userAgent: req.get('user-agent'),
            details: { lockoutMinutes: LOCKOUT_DURATION_MS / 60000 },
          }).catch(() => {});
        }
        throw new DATError(
          ErrorCodes.UNAUTHORIZED,
          'Invalid email or password',
          401
        );
      }

      // SECURITY: Check if account is deactivated (SCIM soft-delete)
      if (user.active === false) {
        throw new DATError(
          ErrorCodes.UNAUTHORIZED,
          'Account is deactivated. Contact your organization administrator.',
          401
        );
      }

      // SECURITY: Check if email is verified
      if (!user.emailVerified) {
        throw new DATError(
          ErrorCodes.UNAUTHORIZED,
          'Please verify your email before signing in. Check your inbox for the verification code.',
          403
        );
      }

      // SECURITY: Check account approval status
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

      // SECURITY: Clear failed login attempts on successful login
      clearFailedLogins(input.email);

      // 2FA gate: if TOTP is enabled, require verification before issuing session
      if (user.totpEnabled) {
        const challengeToken = await generateChallengeToken(user.id);
        return res.json({
          success: true,
          data: {
            requires2FA: true,
            userId: user.id,
            challengeToken,
          },
        });
      }

      // Update last login
      await prisma.user.update({
        where: { id: user.id },
        data: { lastLoginAt: new Date() },
      });

      // SECURITY FIX: Generate secure session token
      const sessionToken = crypto.randomBytes(32).toString('hex');

      // SECURITY FIX: Set httpOnly cookie for session
      setSecureSessionCookie(res, 'dat_session', sessionToken);

      // Also set a session ID for CSRF protection
      const sessionId = crypto.randomBytes(32).toString('hex');
      setSecureSessionCookie(res, 'sessionId', sessionId);

      // Generate a temporary session API key for dashboard use
      // This is a dat_-prefixed key that the API client can use
      // generateAPIKey, hashAPIKey imported at top level
      const sessionApiKey = generateAPIKey();
      const sessionApiKeyHash = hashAPIKey(sessionApiKey);

      // Note: We do NOT delete the old session key here. The auth middleware
      // detects the mismatch between the old key and the new user_session mapping,
      // returning SESSION_REPLACED so the old browser gets a specific message.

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
          // Fallback to system role defaults if resolution fails
          const systemRole = SYSTEM_ROLES.find(r => r.name === (user.role || 'member'));
          userPermissions = systemRole ? [...systemRole.permissions] : [];
        }
      }

      // Store the session API key hash in Redis with TTL (24 hours)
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

      // Store user → session mapping for single-session enforcement
      await setUserSession(user.id, sessionApiKeyHash);

      // Set httpOnly cookie with the session API key (browser auth)
      setSecureSessionCookie(res, 'dat_api_key', sessionApiKey, {
        path: '/api',
        maxAge: SESSION_TTL_SECONDS * 1000,
      });

      // Set a non-httpOnly indicator cookie for frontend auth guards
      // (No secret — just tells the JS "you're logged in" for quick pre-render checks)
      res.cookie('dat_logged_in', '1', {
        httpOnly: false,
        secure: process.env.NODE_ENV === 'production',
        sameSite: (process.env.NODE_ENV === 'production' ? 'strict' : 'lax') as 'strict' | 'lax',
        maxAge: SESSION_TTL_SECONDS * 1000,
        path: '/',
      });

      // Log successful login
      securityEventService.logEvent({
        userId: user.id,
        email: user.email,
        eventType: 'login_success',
        severity: 'info',
        ipAddress: getClientIP(req),
        userAgent: req.get('user-agent'),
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
          token: sessionToken,  // Session token for cookie-based auth
          apiKey: sessionApiKey, // Session API key for API authentication
          message: 'Login successful.',
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/auth/verify-email
 * Verify a user's email address using a token or 6-digit code
 */
router.post(
  '/verify-email',
  emailVerifyRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { token, code, email } = req.body;

      if (!token && !code) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          'Verification token or code is required',
          400
        );
      }

      let user;

      if (token) {
        // Verify by full token (from email link)
        user = await prisma.user.findUnique({
          where: { verificationToken: token },
          include: { organization: true },
        });
      } else if (code && email) {
        // Verify by 6-digit code + email
        user = await prisma.user.findUnique({
          where: { email: email.toLowerCase().trim() },
          include: { organization: true },
        });

        if (user && user.verificationToken) {
          // Check if the code matches the token
          const expectedCode = generateVerificationCode(user.verificationToken);
          if (expectedCode !== code.toString().trim()) {
            throw new DATError(
              ErrorCodes.VALIDATION_ERROR,
              'Invalid verification code. Please check and try again.',
              400
            );
          }
        }
      }

      if (!user) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          'Invalid verification token or code',
          400
        );
      }

      if (user.emailVerified) {
        return res.json({
          success: true,
          data: {
            message: 'Email already verified. You can sign in now.',
            alreadyVerified: true,
          },
        });
      }

      // Check token expiry
      if (user.verificationTokenExpiry && user.verificationTokenExpiry < new Date()) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          'Verification code has expired. Please request a new one.',
          400
        );
      }

      // Mark email as verified and clear token
      await prisma.user.update({
        where: { id: user.id },
        data: {
          emailVerified: true,
          verificationToken: null,
          verificationTokenExpiry: null,
        },
      });

      // Also update organization verification status
      if (user.organizationId) {
        await prisma.organization.update({
          where: { id: user.organizationId },
          data: { verificationStatus: 'email_verified' },
        });
      }

      // ACCOUNT APPROVAL GATE: If user is not approved, don't generate API key or send welcome email
      if ((user as any).accountStatus !== 'approved') {
        // Send admin notification about new registration
        sendNewRegistrationAlert(
          user.email,
          user.firstName,
          user.lastName,
          user.organization?.name || 'N/A'
        ).catch(() => {}); // fire-and-forget

        return res.json({
          success: true,
          data: {
            message: 'Email verified successfully! Your account is pending admin approval.',
            accountPending: true,
            user: {
              id: user.id,
              email: user.email,
              firstName: user.firstName,
              lastName: user.lastName,
            },
          },
        });
      }

      // Generate API key for the user's organization (only for approved users)
      let apiKey = null;
      if (user.organization) {
        // generateAPIKey, hashAPIKey imported at top level
        apiKey = generateAPIKey();
        const apiKeyHash = hashAPIKey(apiKey);

        await prisma.organization.update({
          where: { id: user.organization.id },
          data: { apiKeyHash },
        });
      }

      // Send welcome email (only for approved users)
      if (user.organization) {
        await sendWelcomeEmail(user.email, user.firstName, user.organization.name);
      }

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

      res.json({
        success: true,
        data: {
          message: 'Email verified successfully! Your account is now active.',
          user: {
            id: user.id,
            email: user.email,
            firstName: user.firstName,
            lastName: user.lastName,
            role: user.role,
            permissions: userPermissions,
            emailVerified: true,
          },
          organization: user.organization ? {
            id: user.organization.id,
            did: user.organization.did,
            name: user.organization.name,
          } : null,
          apiKey, // Only shown once
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/auth/resend-verification
 * Resend verification email to a user
 */
router.post(
  '/resend-verification',
  resendVerificationRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { email } = req.body;

      if (!email) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          'Email is required',
          400
        );
      }

      const user = await prisma.user.findUnique({
        where: { email: email.toLowerCase().trim() },
      });

      // Always return success to prevent email enumeration
      if (!user || user.emailVerified) {
        return res.json({
          success: true,
          data: {
            message: 'If an account with that email exists and is not yet verified, a new verification code has been sent.',
          },
        });
      }

      // Generate new verification token
      const verificationToken = crypto.randomBytes(32).toString('hex');
      const verificationTokenExpiry = new Date(Date.now() + VERIFICATION_TOKEN_EXPIRY_MS);

      await prisma.user.update({
        where: { id: user.id },
        data: {
          verificationToken,
          verificationTokenExpiry,
        },
      });

      // Send new verification email
      await sendVerificationEmail(user.email, user.firstName, verificationToken);

      res.json({
        success: true,
        data: {
          message: 'If an account with that email exists and is not yet verified, a new verification code has been sent.',
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/auth/check-verification
 * Check if a user's email is verified (useful for frontend polling)
 */
router.get(
  '/check-verification',
  emailVerifyRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const email = req.query.email as string;

      if (!email) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          'Email is required',
          400
        );
      }

      const user = await prisma.user.findUnique({
        where: { email: email.toLowerCase().trim() },
        select: { emailVerified: true },
      });

      res.json({
        success: true,
        data: {
          verified: user?.emailVerified || false,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/auth/verify-api-key
 * Verify an API key is valid and return associated org info
 */
router.post(
  '/verify-api-key',
  verifyKeyRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { apiKey } = req.body;

      if (!apiKey || !apiKey.startsWith('dat_')) {
        throw new DATError(
          ErrorCodes.INVALID_API_KEY,
          'Invalid API key format',
          401
        );
      }

      // hashAPIKey imported at top level
      const keyHash = hashAPIKey(apiKey);

      // Check organization API key
      const org = await prisma.organization.findFirst({
        where: { apiKeyHash: keyHash },
        include: {
          users: {
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              role: true,
            },
          },
        },
      });

      if (org) {
        const adminUser = org.users.find(u => u.role === 'admin') || org.users[0];

        res.json({
          success: true,
          data: {
            valid: true,
            type: 'organization',
            organization: {
              id: org.id,
              did: org.did,
              name: org.name,
            },
            user: adminUser || null,
          },
        });
        return;
      }

      // Check agent API key
      const agentKey = await prisma.agentAPIKey.findFirst({
        where: {
          keyHash,
          revoked: false,
        },
        include: {
          agent: {
            include: {
              organization: true,
            },
          },
        },
      });

      if (agentKey) {
        // Check expiration
        if (agentKey.expiresAt && agentKey.expiresAt < new Date()) {
          throw new DATError(
            ErrorCodes.API_KEY_EXPIRED,
            'API key has expired',
            401
          );
        }

        res.json({
          success: true,
          data: {
            valid: true,
            type: 'agent',
            agent: {
              did: agentKey.agent.did,
              name: agentKey.agent.name,
            },
            organization: {
              did: agentKey.agent.organization.did,
              name: agentKey.agent.organization.name,
            },
          },
        });
        return;
      }

      throw new DATError(
        ErrorCodes.INVALID_API_KEY,
        'Invalid API key',
        401
      );
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/auth/me
 * Get current user info (requires API key authentication)
 */
router.get(
  '/me',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const authHeader = req.get('Authorization');

      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        throw new DATError(
          ErrorCodes.UNAUTHORIZED,
          'Missing Authorization header',
          401
        );
      }

      const apiKey = authHeader.substring(7);

      if (!apiKey.startsWith('dat_')) {
        throw new DATError(
          ErrorCodes.INVALID_API_KEY,
          'Invalid API key format',
          401
        );
      }

      // hashAPIKey imported at top level
      const keyHash = hashAPIKey(apiKey);

      const org = await prisma.organization.findFirst({
        where: { apiKeyHash: keyHash },
        include: {
          users: {
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              role: true,
            },
          },
        },
      });

      if (!org) {
        throw new DATError(
          ErrorCodes.INVALID_API_KEY,
          'Invalid API key',
          401
        );
      }

      const adminUser = org.users.find(u => u.role === 'admin') || org.users[0];

      res.json({
        success: true,
        data: {
          user: adminUser || {
            email: org.contactEmail,
            firstName: org.name.split(' ')[0],
            lastName: '',
            role: 'admin',
          },
          organization: {
            id: org.id,
            did: org.did,
            name: org.name,
          },
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/auth/csrf-token
 * Get a CSRF token for the current session
 */
router.get(
  '/csrf-token',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // Get or create session ID
      let sessionId = req.cookies?.sessionId;

      if (!sessionId) {
        sessionId = crypto.randomBytes(32).toString('hex');
        // Set secure cookie
        res.cookie('sessionId', sessionId, {
          httpOnly: true,
          secure: process.env.NODE_ENV === 'production',
          sameSite: 'strict',
          maxAge: 24 * 60 * 60 * 1000, // 24 hours
        });
      }

      // Generate CSRF token
      const csrfToken = generateCSRFToken(sessionId);

      res.json({
        success: true,
        data: {
          csrfToken,
          expiresIn: 3600, // 1 hour in seconds
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/auth/change-password
 * Change the authenticated user's password
 */
router.post(
  '/change-password',
  rateLimit({ windowMs: 15 * 60 * 1000, max: 5, message: 'Too many password change attempts' }),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // Authenticate the request
      const authHeader = req.get('Authorization');
      if (!authHeader || !authHeader.startsWith('Bearer dat_')) {
        throw new DATError(ErrorCodes.UNAUTHORIZED, 'Authentication required', 401);
      }

      const apiKey = authHeader.substring(7);
      // hashAPIKey imported at top level
      const keyHash = hashAPIKey(apiKey);

      // Look up the session
      const sessionData = await getSessionKey(keyHash);
      if (!sessionData) {
        throw new DATError(ErrorCodes.UNAUTHORIZED, 'Invalid or expired session', 401);
      }

      const input = ChangePasswordSchema.parse(req.body);

      // Load user
      const user = await prisma.user.findUnique({
        where: { id: sessionData.userId },
      });

      if (!user) {
        throw new DATError(ErrorCodes.UNAUTHORIZED, 'User not found', 404);
      }

      // Verify current password
      if (!verifyPassword(input.currentPassword, user.passwordHash)) {
        throw new DATError(ErrorCodes.UNAUTHORIZED, 'Current password is incorrect', 401);
      }

      // Ensure new password is different from current
      if (verifyPassword(input.newPassword, user.passwordHash)) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          'New password must be different from your current password',
          400
        );
      }

      // Check password history (reject reuse of last 5 passwords)
      if (await isPasswordInHistory(user.id, input.newPassword)) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          'This password has been used recently. Please choose a different password.',
          400
        );
      }

      // Save current password to history before updating
      await addToPasswordHistory(user.id, user.passwordHash);

      // Hash and save new password
      const newPasswordHash = hashPassword(input.newPassword);
      await prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: newPasswordHash },
      });

      // Log password change security event
      securityEventService.logEvent({
        userId: user.id,
        email: user.email,
        eventType: 'password_changed',
        severity: 'critical',
        ipAddress: getClientIP(req),
        userAgent: req.get('user-agent'),
      }).catch(() => {});

      // Invalidate current session so user must re-login
      await deleteSessionKey(keyHash);
      await deleteUserSession(user.id);

      // Clear session cookies
      clearSecureSessionCookie(res, 'dat_session');
      clearSecureSessionCookie(res, 'sessionId');

      res.json({
        success: true,
        data: {
          message: 'Password changed successfully. Please sign in again.',
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/auth/logout
 * Logout and clear session cookies
 */
router.post(
  '/logout',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // Invalidate session key in Redis if provided
      // Check cookie first, then Authorization header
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

      let loggedOutUserId: string | undefined;

      if (apiKey) {
        // hashAPIKey imported at top level
        const keyHash = hashAPIKey(apiKey);

        // Clean up user → session mapping
        const sessionData = await getSessionKey(keyHash);
        if (sessionData?.userId) {
          loggedOutUserId = sessionData.userId;
          await deleteUserSession(sessionData.userId);
        }

        await deleteSessionKey(keyHash);
      }

      // Log logout event
      if (loggedOutUserId) {
        const user = await prisma.user.findUnique({
          where: { id: loggedOutUserId },
          select: { email: true },
        });
        securityEventService.logEvent({
          userId: loggedOutUserId,
          email: user?.email,
          eventType: 'logout',
          severity: 'info',
          ipAddress: getClientIP(req),
          userAgent: req.get('user-agent'),
        }).catch(() => {});
      }

      // SECURITY: Clear all session cookies
      clearSecureSessionCookie(res, 'dat_session');
      clearSecureSessionCookie(res, 'sessionId');
      clearSecureSessionCookie(res, 'dat_api_key');
      res.clearCookie('dat_logged_in', { path: '/' });

      res.json({
        success: true,
        data: {
          message: 'Logged out successfully',
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/auth/scopes
 * Returns all available API key scopes
 */
router.get(
  '/scopes',
  async (_req: Request, res: Response) => {
    const { ALL_SCOPES, SCOPES } = await import('../middleware/scopes.js');

    res.json({
      success: true,
      data: {
        scopes: ALL_SCOPES,
        categories: {
          agents: [SCOPES.AGENTS_READ, SCOPES.AGENTS_WRITE, SCOPES.AGENTS_KEYS_MANAGE],
          did: [SCOPES.DID_READ, SCOPES.DID_WRITE],
          credentials: [SCOPES.CREDENTIALS_READ, SCOPES.CREDENTIALS_WRITE],
          webhooks: [SCOPES.WEBHOOKS_READ, SCOPES.WEBHOOKS_WRITE, SCOPES.WEBHOOKS_TEST],
          verification: [SCOPES.VERIFICATION_READ, SCOPES.VERIFICATION_WRITE],
          organizations: [SCOPES.ORGANIZATIONS_READ, SCOPES.ORGANIZATIONS_WRITE],
          security: [SCOPES.SECURITY_READ],
        },
        legacy: {
          read: 'Expands to all :read scopes + security:read',
          write: 'Expands to all :write scopes + agents:keys:manage + webhooks:test',
        },
      },
    });
  }
);

// ============================================================================
// GET /internal/profile/:userId — Internal: return user profile for dat-agent
// Service-to-service only (X-Admin-Secret auth)
// Used by dat-agent to inject user name, timezone, preferences into system prompt
// ============================================================================

const ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

router.get('/internal/profile/:userId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const provided = req.headers['x-admin-secret'] as string;
    if (!ADMIN_SECRET || !provided || provided !== ADMIN_SECRET) {
      res.status(403).json({ success: false, error: 'Forbidden' });
      return;
    }

    const { userId } = req.params;
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        role: true,
        timezone: true,
        preferences: true,
        approvalRoles: true,
        organization: {
          select: {
            name: true,
            did: true,
          },
        },
      },
    });

    if (!user) {
      res.status(404).json({ success: false, error: 'User not found' });
      return;
    }

    res.json({
      success: true,
      data: {
        userId: user.id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        role: user.role,
        timezone: user.timezone || null,
        preferences: user.preferences || {},
        approvalRoles: user.approvalRoles,
        organizationName: user.organization?.name || null,
        organizationDid: user.organization?.did || null,
      },
    });
  } catch (error) {
    next(error);
  }
});

export { router as authRoutes };
