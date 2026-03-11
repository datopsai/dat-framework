// ============================================================================
// Team Management Routes
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import * as crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import { hashAPIKey, generateAPIKey } from '@dat/crypto';
import { DATError, ErrorCodes } from '../middleware/errorHandler.js';
import { prisma } from '../lib/prisma.js';
import { getSessionKey, getUserSession, deleteSessionKey, deleteUserSession } from './auth.js';
import { SYSTEM_ROLES } from '@dat/identity-common';
import { sendInvitationEmail, sendRoleChangeEmail, sendRemovalEmail, sendApprovalEmail, sendRejectionEmail, sendWelcomeEmail } from '../services/emailService.js';
import { logger } from '../index.js';

const router = Router();

const APP_URL = process.env.APP_URL || 'https://datops.ai';
const INVITATION_TOKEN_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

// ============================================================================
// Session Auth Helper — resolves user from session cookie
// ============================================================================

interface SessionUser {
  userId: string;
  role: string;
  organizationId: string;
  organizationDid: string;
}

async function resolveSessionUser(req: Request): Promise<SessionUser> {
  const apiKey = req.cookies?.dat_api_key;
  if (!apiKey || typeof apiKey !== 'string' || !apiKey.startsWith('dat_')) {
    throw new DATError(ErrorCodes.UNAUTHORIZED, 'Authentication required', 401);
  }

  const keyHash = hashAPIKey(apiKey);
  const sessionData = await getSessionKey(keyHash);

  if (!sessionData) {
    throw new DATError(ErrorCodes.UNAUTHORIZED, 'Session expired. Please log in again.', 401);
  }

  if (sessionData.expiresAt < new Date()) {
    throw new DATError(ErrorCodes.UNAUTHORIZED, 'Session expired. Please log in again.', 401);
  }

  // Resolve organization ID from DID
  const org = await prisma.organization.findUnique({
    where: { did: sessionData.organizationDid },
    select: { id: true, did: true },
  });

  if (!org) {
    throw new DATError(ErrorCodes.UNAUTHORIZED, 'Organization not found', 401);
  }

  return {
    userId: sessionData.userId,
    role: sessionData.role || 'member',
    organizationId: org.id,
    organizationDid: org.did,
  };
}

function requireAdmin(user: SessionUser): void {
  if (user.role !== 'admin') {
    throw new DATError(ErrorCodes.FORBIDDEN, 'Admin access required', 403);
  }
}

/**
 * Validate that a role exists in the org (custom or system) and that the
 * caller has sufficient priority to assign it (escalation prevention).
 */
async function validateRoleForOrg(
  orgDid: string,
  roleName: string,
  callerRole: string
): Promise<void> {
  // Look up target role — custom first, then system fallback
  let targetPriority: number;

  const customRole = await prisma.customRole.findUnique({
    where: { organizationDid_name: { organizationDid: orgDid, name: roleName } },
  });

  if (customRole) {
    targetPriority = customRole.priority;
  } else {
    const systemRole = SYSTEM_ROLES.find(r => r.name === roleName);
    if (!systemRole) {
      throw new DATError(
        ErrorCodes.VALIDATION_ERROR,
        `Role "${roleName}" does not exist in this organization.`,
        400
      );
    }
    targetPriority = systemRole.priority;
  }

  // Resolve caller's priority
  let callerPriority: number;
  const callerCustomRole = await prisma.customRole.findUnique({
    where: { organizationDid_name: { organizationDid: orgDid, name: callerRole } },
  });

  if (callerCustomRole) {
    callerPriority = callerCustomRole.priority;
  } else {
    const callerSystemRole = SYSTEM_ROLES.find(r => r.name === callerRole);
    callerPriority = callerSystemRole?.priority || 0;
  }

  // Escalation prevention: can only assign roles with priority strictly less than own
  if (targetPriority >= callerPriority) {
    throw new DATError(
      ErrorCodes.FORBIDDEN,
      'Cannot assign a role with equal or higher priority than your own.',
      403
    );
  }
}

// ============================================================================
// Rate Limiting
// ============================================================================

const inviteRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 10, // 10 invites per hour
  message: {
    success: false,
    error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Too many invitations. Please try again later.' },
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// ============================================================================
// Validation Schemas
// ============================================================================

const InviteSchema = z.object({
  email: z.string().email('Invalid email address'),
  role: z.string().min(1).max(50).default('member'),
});

const AcceptInviteSchema = z.object({
  token: z.string().min(1),
  firstName: z.string().min(1).max(100),
  lastName: z.string().min(1).max(100),
  password: z.string()
    .min(8, 'Password must be at least 8 characters')
    .max(128)
    .refine(pw => /[a-z]/.test(pw), { message: 'Password must contain at least one lowercase letter' })
    .refine(pw => /[A-Z]/.test(pw), { message: 'Password must contain at least one uppercase letter' })
    .refine(pw => /[0-9]/.test(pw), { message: 'Password must contain at least one number' })
    .refine(pw => /[^a-zA-Z0-9]/.test(pw), { message: 'Password must contain at least one special character' }),
});

const ChangeRoleSchema = z.object({
  role: z.string().min(1).max(50),
});

// ============================================================================
// Helpers
// ============================================================================

const PBKDF2_ITERATIONS = 600000;
const PBKDF2_KEY_LENGTH = 64;
const PBKDF2_DIGEST = 'sha512';

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(32).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, PBKDF2_KEY_LENGTH, PBKDF2_DIGEST).toString('hex');
  return `${salt}:${hash}:${PBKDF2_ITERATIONS}`;
}

// Blocked disposable email domains (reuse from auth.ts)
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

// ============================================================================
// Routes
// ============================================================================

/**
 * GET /api/v1/auth/team/me
 * Get current user's team info
 */
router.get('/me', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionUser = await resolveSessionUser(req);

    const user = await prisma.user.findUnique({
      where: { id: sessionUser.userId },
      select: { id: true, role: true, isOrgCreator: true },
    });

    const org = await prisma.organization.findUnique({
      where: { id: sessionUser.organizationId },
      select: { id: true, name: true, did: true },
    });

    const memberCount = await prisma.user.count({
      where: { organizationId: sessionUser.organizationId },
    });

    res.json({
      success: true,
      data: {
        role: user?.role || 'member',
        isOrgCreator: user?.isOrgCreator || false,
        organization: org ? { id: org.id, name: org.name, did: org.did } : null,
        memberCount,
      },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/v1/auth/team/
 * List team members for current user's organization
 */
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionUser = await resolveSessionUser(req);

    const members = await prisma.user.findMany({
      where: { organizationId: sessionUser.organizationId },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        role: true,
        isOrgCreator: true,
        approvalRoles: true,
        lastLoginAt: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    res.json({
      success: true,
      data: { members },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/v1/auth/team/invite
 * Invite a new team member by email (admin only)
 */
router.post(
  '/invite',
  inviteRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const sessionUser = await resolveSessionUser(req);
      requireAdmin(sessionUser);

      const input = InviteSchema.parse(req.body);

      // Validate role exists and caller has sufficient priority
      await validateRoleForOrg(sessionUser.organizationDid, input.role, sessionUser.role);

      // Validate email
      if (isDisposableEmail(input.email)) {
        throw new DATError(ErrorCodes.VALIDATION_ERROR, 'Disposable email addresses are not allowed.', 400);
      }

      // Check if user already exists in this org
      const existingUser = await prisma.user.findUnique({
        where: { email: input.email },
      });

      if (existingUser && existingUser.organizationId === sessionUser.organizationId) {
        throw new DATError(ErrorCodes.VALIDATION_ERROR, 'This user is already a member of your organization.', 400);
      }

      if (existingUser) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          'This email is already registered with another organization. The user must be removed from their current org first.',
          400
        );
      }

      // Check for existing pending invitation
      const existingInvite = await prisma.invitation.findFirst({
        where: {
          email: input.email,
          organizationId: sessionUser.organizationId,
          status: 'pending',
          tokenExpiry: { gt: new Date() },
        },
      });

      if (existingInvite) {
        throw new DATError(ErrorCodes.VALIDATION_ERROR, 'A pending invitation already exists for this email.', 400);
      }

      // Create invitation
      const token = crypto.randomBytes(32).toString('hex');
      const tokenExpiry = new Date(Date.now() + INVITATION_TOKEN_EXPIRY_MS);

      const invitation = await prisma.invitation.create({
        data: {
          email: input.email,
          organizationId: sessionUser.organizationId,
          role: input.role,
          invitedBy: sessionUser.userId,
          token,
          tokenExpiry,
          status: 'pending',
        },
      });

      // Get inviter and org details for email
      const inviter = await prisma.user.findUnique({
        where: { id: sessionUser.userId },
        select: { firstName: true, lastName: true },
      });

      const org = await prisma.organization.findUnique({
        where: { id: sessionUser.organizationId },
        select: { name: true },
      });

      const inviterName = inviter ? `${inviter.firstName} ${inviter.lastName}` : 'A team admin';
      const orgName = org?.name || 'your organization';
      const acceptLink = `${APP_URL}/pages/accept-invite.html?token=${token}`;

      // Send invitation email
      await sendInvitationEmail(input.email, inviterName, orgName, input.role, acceptLink);

      logger.info('Team invitation sent', { email: input.email, role: input.role, orgId: sessionUser.organizationId });

      res.status(201).json({
        success: true,
        data: {
          invitation: {
            id: invitation.id,
            email: invitation.email,
            role: invitation.role,
            status: invitation.status,
            tokenExpiry: invitation.tokenExpiry,
            createdAt: invitation.createdAt,
          },
          message: `Invitation sent to ${input.email}.`,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/auth/team/invitations
 * List invitations for the organization (admin only)
 */
router.get('/invitations', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionUser = await resolveSessionUser(req);
    requireAdmin(sessionUser);

    const invitations = await prisma.invitation.findMany({
      where: { organizationId: sessionUser.organizationId },
      select: {
        id: true,
        email: true,
        role: true,
        status: true,
        tokenExpiry: true,
        acceptedAt: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    // Mark expired invitations
    const now = new Date();
    const enriched = invitations.map(inv => ({
      ...inv,
      isExpired: inv.status === 'pending' && inv.tokenExpiry < now,
    }));

    res.json({
      success: true,
      data: { invitations: enriched },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * DELETE /api/v1/auth/team/invitations/:id
 * Revoke a pending invitation (admin only)
 */
router.delete('/invitations/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionUser = await resolveSessionUser(req);
    requireAdmin(sessionUser);

    const invitationId = req.params.id;

    const invitation = await prisma.invitation.findUnique({
      where: { id: invitationId },
    });

    if (!invitation || invitation.organizationId !== sessionUser.organizationId) {
      throw new DATError(ErrorCodes.INVALID_REQUEST, 'Invitation not found', 404);
    }

    if (invitation.status !== 'pending') {
      throw new DATError(ErrorCodes.VALIDATION_ERROR, `Cannot revoke a ${invitation.status} invitation.`, 400);
    }

    await prisma.invitation.update({
      where: { id: invitationId },
      data: { status: 'revoked' },
    });

    logger.info('Invitation revoked', { invitationId, email: invitation.email });

    res.json({
      success: true,
      data: { message: 'Invitation revoked.' },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/v1/auth/team/accept-invite
 * Verify an invitation token and return details (public, no auth)
 */
router.get('/accept-invite', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const token = req.query.token as string;
    if (!token) {
      throw new DATError(ErrorCodes.VALIDATION_ERROR, 'Invitation token is required.', 400);
    }

    const invitation = await prisma.invitation.findUnique({
      where: { token },
      include: {
        organization: { select: { name: true } },
      },
    });

    if (!invitation) {
      throw new DATError(ErrorCodes.INVALID_REQUEST, 'Invalid invitation link.', 404);
    }

    if (invitation.status !== 'pending') {
      throw new DATError(ErrorCodes.VALIDATION_ERROR, `This invitation has already been ${invitation.status}.`, 400);
    }

    if (invitation.tokenExpiry < new Date()) {
      // Auto-expire
      await prisma.invitation.update({ where: { id: invitation.id }, data: { status: 'expired' } });
      throw new DATError(ErrorCodes.VALIDATION_ERROR, 'This invitation has expired. Please ask your admin for a new one.', 400);
    }

    // Get inviter name
    const inviter = await prisma.user.findUnique({
      where: { id: invitation.invitedBy },
      select: { firstName: true, lastName: true },
    });

    res.json({
      success: true,
      data: {
        email: invitation.email,
        role: invitation.role,
        organizationName: invitation.organization.name,
        invitedBy: inviter ? `${inviter.firstName} ${inviter.lastName}` : 'A team admin',
        tokenExpiry: invitation.tokenExpiry,
      },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/v1/auth/team/accept-invite
 * Accept an invitation and create account (public, no auth)
 */
router.post('/accept-invite', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const input = AcceptInviteSchema.parse(req.body);

    const invitation = await prisma.invitation.findUnique({
      where: { token: input.token },
      include: {
        organization: { select: { id: true, name: true, did: true } },
      },
    });

    if (!invitation) {
      throw new DATError(ErrorCodes.INVALID_REQUEST, 'Invalid invitation link.', 404);
    }

    if (invitation.status !== 'pending') {
      throw new DATError(ErrorCodes.VALIDATION_ERROR, `This invitation has already been ${invitation.status}.`, 400);
    }

    if (invitation.tokenExpiry < new Date()) {
      await prisma.invitation.update({ where: { id: invitation.id }, data: { status: 'expired' } });
      throw new DATError(ErrorCodes.VALIDATION_ERROR, 'This invitation has expired. Please ask your admin for a new one.', 400);
    }

    // Check if email already registered
    const existingUser = await prisma.user.findUnique({ where: { email: invitation.email } });
    if (existingUser) {
      throw new DATError(ErrorCodes.VALIDATION_ERROR, 'This email is already registered. Please log in instead.', 400);
    }

    // Create user with invited role (email pre-verified via trusted invite link)
    // Invited users bypass the approval gate — they're pre-vetted by an org admin
    const passwordHash = hashPassword(input.password);
    const user = await prisma.user.create({
      data: {
        email: invitation.email,
        passwordHash,
        firstName: input.firstName,
        lastName: input.lastName,
        organizationId: invitation.organization.id,
        role: invitation.role,
        emailVerified: true,
        isOrgCreator: false,
        accountStatus: 'approved',
      },
    });

    // Seed password history
    await prisma.passwordHistory.create({
      data: { userId: user.id, passwordHash },
    });

    // Mark invitation as accepted
    await prisma.invitation.update({
      where: { id: invitation.id },
      data: { status: 'accepted', acceptedAt: new Date() },
    });

    logger.info('Invitation accepted', { email: invitation.email, role: invitation.role, userId: user.id });

    res.status(201).json({
      success: true,
      data: {
        user: {
          id: user.id,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          role: user.role,
        },
        organization: {
          id: invitation.organization.id,
          did: invitation.organization.did,
          name: invitation.organization.name,
        },
        message: 'Account created! You can now log in.',
      },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * PUT /api/v1/auth/team/members/:userId/role
 * Change a team member's role (admin only)
 */
router.put('/members/:userId/role', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionUser = await resolveSessionUser(req);
    requireAdmin(sessionUser);

    const targetUserId = req.params.userId;
    const input = ChangeRoleSchema.parse(req.body);

    // Validate role exists and caller has sufficient priority
    await validateRoleForOrg(sessionUser.organizationDid, input.role, sessionUser.role);

    // Cannot change own role
    if (targetUserId === sessionUser.userId) {
      throw new DATError(ErrorCodes.VALIDATION_ERROR, 'You cannot change your own role.', 400);
    }

    // Find target user
    const targetUser = await prisma.user.findUnique({
      where: { id: targetUserId },
      select: { id: true, email: true, firstName: true, organizationId: true, role: true, isOrgCreator: true },
    });

    if (!targetUser || targetUser.organizationId !== sessionUser.organizationId) {
      throw new DATError(ErrorCodes.INVALID_REQUEST, 'Team member not found.', 404);
    }

    // Cannot change org creator's role
    if (targetUser.isOrgCreator) {
      throw new DATError(ErrorCodes.FORBIDDEN, 'Cannot change the role of the organization creator.', 403);
    }

    const oldRole = targetUser.role;

    // Update role
    await prisma.user.update({
      where: { id: targetUserId },
      data: { role: input.role },
    });

    // Invalidate target user's session so they re-login with new permissions
    try {
      const sessionHash = await getUserSession(targetUserId);
      if (sessionHash) {
        await deleteSessionKey(sessionHash);
      }
      await deleteUserSession(targetUserId);
    } catch {
      // Non-fatal — user will get new permissions on next login
    }

    // Get org name for email
    const org = await prisma.organization.findUnique({
      where: { id: sessionUser.organizationId },
      select: { name: true },
    });

    // Send notification email
    await sendRoleChangeEmail(
      targetUser.email,
      targetUser.firstName,
      org?.name || 'your organization',
      oldRole,
      input.role
    );

    logger.info('Team member role changed', { targetUserId, oldRole, newRole: input.role });

    res.json({
      success: true,
      data: { message: `Role changed from ${oldRole} to ${input.role}.` },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * DELETE /api/v1/auth/team/members/:userId
 * Remove a team member (admin only)
 */
router.delete('/members/:userId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionUser = await resolveSessionUser(req);
    requireAdmin(sessionUser);

    const targetUserId = req.params.userId;

    // Cannot remove self
    if (targetUserId === sessionUser.userId) {
      throw new DATError(ErrorCodes.VALIDATION_ERROR, 'You cannot remove yourself from the organization.', 400);
    }

    // Find target user
    const targetUser = await prisma.user.findUnique({
      where: { id: targetUserId },
      select: { id: true, email: true, firstName: true, organizationId: true, isOrgCreator: true },
    });

    if (!targetUser || targetUser.organizationId !== sessionUser.organizationId) {
      throw new DATError(ErrorCodes.INVALID_REQUEST, 'Team member not found.', 404);
    }

    // Cannot remove org creator
    if (targetUser.isOrgCreator) {
      throw new DATError(ErrorCodes.FORBIDDEN, 'Cannot remove the organization creator.', 403);
    }

    // Get org name for email
    const org = await prisma.organization.findUnique({
      where: { id: sessionUser.organizationId },
      select: { name: true },
    });

    // Remove user: delete password history, then delete user
    await prisma.passwordHistory.deleteMany({ where: { userId: targetUserId } });
    await prisma.user.delete({ where: { id: targetUserId } });

    // Send notification email
    await sendRemovalEmail(
      targetUser.email,
      targetUser.firstName,
      org?.name || 'your organization'
    );

    logger.info('Team member removed', { targetUserId, email: targetUser.email });

    res.json({
      success: true,
      data: { message: 'Team member removed.' },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// Approval Roles Management
// ============================================================================

const ApprovalRolesSchema = z.object({
  approvalRoles: z.array(z.string().min(1).max(50)).max(10),
});

/**
 * GET /api/v1/auth/team/:userId/approval-roles
 * Get user's approval roles (admin only)
 */
router.get('/:userId/approval-roles', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionUser = await resolveSessionUser(req);
    requireAdmin(sessionUser);

    const { userId } = req.params;

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, firstName: true, lastName: true, approvalRoles: true, organizationId: true },
    });

    if (!user || user.organizationId !== sessionUser.organizationId) {
      throw new DATError('NOT_FOUND' as any, 'User not found', 404);
    }

    res.json({
      success: true,
      data: {
        userId: user.id,
        email: user.email,
        name: `${user.firstName} ${user.lastName}`,
        approvalRoles: user.approvalRoles || [],
      },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * PUT /api/v1/auth/team/:userId/approval-roles
 * Set user's approval roles (admin only)
 */
router.put('/:userId/approval-roles', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionUser = await resolveSessionUser(req);
    requireAdmin(sessionUser);

    const { userId } = req.params;
    const input = ApprovalRolesSchema.parse(req.body);

    // Normalize: lowercase, trim, deduplicate
    const normalizedRoles = [...new Set(input.approvalRoles.map(r => r.toLowerCase().trim()))];

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, organizationId: true },
    });

    if (!user || user.organizationId !== sessionUser.organizationId) {
      throw new DATError('NOT_FOUND' as any, 'User not found', 404);
    }

    const updated = await prisma.user.update({
      where: { id: userId },
      data: { approvalRoles: normalizedRoles },
      select: { id: true, approvalRoles: true },
    });

    logger.info('Approval roles updated', { userId, approvalRoles: normalizedRoles, updatedBy: sessionUser.userId });

    res.json({
      success: true,
      data: {
        userId: updated.id,
        approvalRoles: updated.approvalRoles,
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// Account Approval — Platform Admin Endpoints
// ============================================================================

const PLATFORM_ORG_DID = process.env.PLATFORM_ORG_DID || 'did:dat:testnet:org_example_00000000';

function requirePlatformAdmin(user: SessionUser): void {
  if (user.role !== 'admin' || user.organizationDid !== PLATFORM_ORG_DID) {
    throw new DATError(ErrorCodes.FORBIDDEN, 'Platform admin access required', 403);
  }
}

/**
 * GET /api/v1/auth/team/pending-users?status=pending|approved|rejected
 * List users by account status with counts
 */
router.get('/pending-users', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionUser = await resolveSessionUser(req);
    requirePlatformAdmin(sessionUser);

    const status = (req.query.status as string) || 'pending';
    if (!['pending', 'approved', 'rejected'].includes(status)) {
      throw new DATError(ErrorCodes.VALIDATION_ERROR, 'Invalid status filter. Use: pending, approved, or rejected.', 400);
    }

    // Get users with the requested status
    const users = await prisma.user.findMany({
      where: { accountStatus: status },
      include: { organization: { select: { id: true, name: true, did: true } } },
      orderBy: { createdAt: 'desc' },
    });

    // Get counts for all statuses
    const [pendingCount, approvedCount, rejectedCount] = await Promise.all([
      prisma.user.count({ where: { accountStatus: 'pending' } }),
      prisma.user.count({ where: { accountStatus: 'approved' } }),
      prisma.user.count({ where: { accountStatus: 'rejected' } }),
    ]);

    res.json({
      success: true,
      data: {
        users: users.map(u => ({
          id: u.id,
          email: u.email,
          firstName: u.firstName,
          lastName: u.lastName,
          emailVerified: u.emailVerified,
          accountStatus: (u as any).accountStatus,
          organization: u.organization ? { name: u.organization.name, did: u.organization.did } : null,
          createdAt: u.createdAt,
        })),
        counts: {
          pending: pendingCount,
          approved: approvedCount,
          rejected: rejectedCount,
        },
      },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/v1/auth/team/approve-user
 * Approve a pending user registration
 */
router.post('/approve-user', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionUser = await resolveSessionUser(req);
    requirePlatformAdmin(sessionUser);

    const { userId } = req.body;
    if (!userId) {
      throw new DATError(ErrorCodes.VALIDATION_ERROR, 'userId is required', 400);
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { organization: true },
    });

    if (!user) {
      throw new DATError('USER_NOT_FOUND' as any, 'User not found', 404);
    }

    if ((user as any).accountStatus === 'approved') {
      return res.json({ success: true, data: { message: 'User is already approved.' } });
    }

    // Set status to approved
    await prisma.user.update({
      where: { id: userId },
      data: { accountStatus: 'approved' },
    });

    // Generate API key for the user's organization if it doesn't have one
    if (user.organization && !user.organization.apiKeyHash) {
      const apiKey = generateAPIKey();
      const apiKeyHash = hashAPIKey(apiKey);
      await prisma.organization.update({
        where: { id: user.organization.id },
        data: { apiKeyHash },
      });
    }

    // Send approval + welcome emails
    sendApprovalEmail(user.email, user.firstName).catch(() => {});
    if (user.organization) {
      sendWelcomeEmail(user.email, user.firstName, user.organization.name).catch(() => {});
    }

    logger.info('User approved', { userId, approvedBy: sessionUser.userId, email: user.email });

    res.json({
      success: true,
      data: { message: `User ${user.email} has been approved.` },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/v1/auth/team/reject-user
 * Reject a pending user registration
 */
router.post('/reject-user', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionUser = await resolveSessionUser(req);
    requirePlatformAdmin(sessionUser);

    const { userId, reason } = req.body;
    if (!userId) {
      throw new DATError(ErrorCodes.VALIDATION_ERROR, 'userId is required', 400);
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new DATError('USER_NOT_FOUND' as any, 'User not found', 404);
    }

    if ((user as any).accountStatus === 'rejected') {
      return res.json({ success: true, data: { message: 'User is already rejected.' } });
    }

    // Set status to rejected
    await prisma.user.update({
      where: { id: userId },
      data: { accountStatus: 'rejected' },
    });

    // Send rejection email with optional reason
    sendRejectionEmail(user.email, user.firstName, reason).catch(() => {});

    logger.info('User rejected', { userId, rejectedBy: sessionUser.userId, email: user.email, reason });

    res.json({
      success: true,
      data: { message: `User ${user.email} has been rejected.` },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// Exports
// ============================================================================

export { router as teamRoutes };
