// ============================================================================
// SCIM 2.0 User CRUD Routes — RFC 7644 Compliant
// ============================================================================
//
// Endpoints (all require Bearer token auth via scimAuth middleware):
//   GET    /Users         — List users with filter, pagination
//   GET    /Users/:id     — Get single user
//   POST   /Users         — Create user
//   PUT    /Users/:id     — Replace user (full)
//   PATCH  /Users/:id     — Partial update (add/replace/remove)
//   DELETE /Users/:id     — Delete user
// ============================================================================

import { Router, Request, Response } from 'express';
import * as crypto from 'crypto';
import { prisma } from '../lib/prisma.js';
import { logger } from '../index.js';
import { securityEventService } from '../services/securityEvents.js';
import {
  toScimUser,
  toScimError,
  toScimListResponse,
  applyUserPatchOps,
  filterToWhere,
  SCIM_SCHEMAS,
} from '../services/scimService.js';

const router = Router();

const BASE_URL = process.env.BASE_URL || 'https://www.datops.ai';

/**
 * Validate a role name against CustomRole for the org, falling back to 'member'.
 * Returns a valid roleName that exists in the org's custom roles.
 */
async function resolveValidRoleName(orgId: string, roleName: string): Promise<string> {
  try {
    const org = await prisma.organization.findUnique({
      where: { id: orgId },
      select: { did: true },
    });
    if (!org) return 'member';

    const customRole = await prisma.customRole.findUnique({
      where: { organizationDid_name: { organizationDid: org.did, name: roleName } },
    });
    return customRole ? roleName : 'member';
  } catch {
    return 'member';
  }
}
const SCIM_BASE = `${BASE_URL}/api/v1/scim/v2`;

// ============================================================================
// GET /Users — List with filter & pagination
// ============================================================================

router.get('/', async (req: Request, res: Response) => {
  try {
    const orgId = req.scimOrg!.organizationId;
    const filterStr = (req.query.filter as string) || '';
    const startIndex = Math.max(1, parseInt(req.query.startIndex as string) || 1);
    const count = Math.min(200, Math.max(1, parseInt(req.query.count as string) || 100));

    const where = filterToWhere(filterStr, orgId);
    const [users, totalResults] = await Promise.all([
      prisma.user.findMany({
        where,
        skip: startIndex - 1,
        take: count,
        orderBy: { createdAt: 'asc' },
      }),
      prisma.user.count({ where }),
    ]);

    const resources = users.map((u: any) => toScimUser(u, SCIM_BASE));
    const response = toScimListResponse(resources, totalResults, startIndex, users.length);
    res.set('Content-Type', 'application/scim+json').json(response);
  } catch (error) {
    logger.error('SCIM list users error:', error);
    res.status(500).set('Content-Type', 'application/scim+json')
      .json(toScimError(500, 'serverUnavailable', 'Internal server error'));
  }
});

// ============================================================================
// GET /Users/:id — Get single user
// ============================================================================

router.get('/:id', async (req: Request, res: Response) => {
  try {
    const orgId = req.scimOrg!.organizationId;
    const user = await prisma.user.findFirst({
      where: { id: req.params.id, organizationId: orgId },
    });

    if (!user) {
      res.status(404).set('Content-Type', 'application/scim+json')
        .json(toScimError(404, 'resourceNotFound', `User ${req.params.id} not found`));
      return;
    }

    res.set('Content-Type', 'application/scim+json').json(toScimUser(user as any, SCIM_BASE));
  } catch (error) {
    logger.error('SCIM get user error:', error);
    res.status(500).set('Content-Type', 'application/scim+json')
      .json(toScimError(500, 'serverUnavailable', 'Internal server error'));
  }
});

// ============================================================================
// POST /Users — Create user
// ============================================================================

router.post('/', async (req: Request, res: Response) => {
  try {
    const orgId = req.scimOrg!.organizationId;
    const body = req.body;

    // Extract SCIM attributes
    const userName = body.userName;
    const givenName = body.name?.givenName || '';
    const familyName = body.name?.familyName || '';
    const externalId = body.externalId || null;
    const active = body.active !== false;

    // Also accept email from emails array
    let email = userName;
    if (body.emails && Array.isArray(body.emails) && body.emails.length > 0) {
      const primary = body.emails.find((e: any) => e.primary) || body.emails[0];
      if (primary?.value) email = primary.value;
    }

    if (!email) {
      res.status(400).set('Content-Type', 'application/scim+json')
        .json(toScimError(400, 'invalidValue', 'userName or emails[0].value is required'));
      return;
    }

    // Check uniqueness
    const existing = await prisma.user.findFirst({
      where: {
        OR: [
          { email },
          ...(externalId ? [{ externalId }] : []),
        ],
      },
    });

    if (existing) {
      const conflictField = existing.email === email ? 'userName' : 'externalId';
      res.status(409).set('Content-Type', 'application/scim+json')
        .json(toScimError(409, 'uniqueness', `${conflictField} "${conflictField === 'userName' ? email : externalId}" already exists`));
      return;
    }

    // Check if org has SAML config for authMethod
    const samlConfig = await prisma.samlConfig.findUnique({
      where: { organizationId: orgId },
      select: { enabled: true },
    });
    const authMethod = samlConfig?.enabled ? 'saml' : 'password';

    // Generate random password (SCIM users authenticate via SSO)
    const randomPassword = crypto.randomBytes(32).toString('hex');
    const salt = crypto.randomBytes(32).toString('hex');
    const iterations = 310000;
    const hash = crypto.pbkdf2Sync(randomPassword, salt, iterations, 64, 'sha512').toString('hex');
    const passwordHash = `${salt}:${hash}:${iterations}`;

    // Validate defaultRole against CustomRole table, fall back to 'member'
    const validatedRole = await resolveValidRoleName(orgId, req.scimOrg!.defaultRole);

    const user = await prisma.user.create({
      data: {
        email,
        passwordHash,
        firstName: givenName || email.split('@')[0],
        lastName: familyName || '',
        organizationId: orgId,
        role: validatedRole,
        roleName: validatedRole,
        emailVerified: req.scimOrg!.autoActivate,
        externalId,
        active,
        scimManaged: true,
        authMethod,
      },
    });

    // Update SCIM config stats
    await prisma.scimConfig.update({
      where: { organizationId: orgId },
      data: {
        lastSyncAt: new Date(),
        totalProvisioned: { increment: 1 },
      },
    });

    // Log security event (fire-and-forget)
    securityEventService.logEvent({
      userId: user.id,
      email: user.email,
      eventType: 'scim_user_created',
      severity: 'info',
      details: { externalId, scimManaged: true, idpType: req.scimOrg!.idpType },
    });

    logger.info(`SCIM user created: ${email} (org: ${orgId})`);
    res.status(201).set('Content-Type', 'application/scim+json').json(toScimUser(user as any, SCIM_BASE));
  } catch (error: any) {
    logger.error('SCIM create user error:', error);
    if (error.code === 'P2002') {
      res.status(409).set('Content-Type', 'application/scim+json')
        .json(toScimError(409, 'uniqueness', 'User with this email or externalId already exists'));
      return;
    }
    res.status(500).set('Content-Type', 'application/scim+json')
      .json(toScimError(500, 'serverUnavailable', 'Internal server error'));
  }
});

// ============================================================================
// PUT /Users/:id — Full replace
// ============================================================================

router.put('/:id', async (req: Request, res: Response) => {
  try {
    const orgId = req.scimOrg!.organizationId;
    const body = req.body;

    const existing = await prisma.user.findFirst({
      where: { id: req.params.id, organizationId: orgId },
    });

    if (!existing) {
      res.status(404).set('Content-Type', 'application/scim+json')
        .json(toScimError(404, 'resourceNotFound', `User ${req.params.id} not found`));
      return;
    }

    // Extract SCIM attributes
    let email = body.userName;
    if (body.emails && Array.isArray(body.emails) && body.emails.length > 0) {
      const primary = body.emails.find((e: any) => e.primary) || body.emails[0];
      if (primary?.value) email = primary.value;
    }

    // Check email uniqueness if changed
    if (email && email !== existing.email) {
      const emailExists = await prisma.user.findFirst({ where: { email, id: { not: existing.id } } });
      if (emailExists) {
        res.status(409).set('Content-Type', 'application/scim+json')
          .json(toScimError(409, 'uniqueness', `userName "${email}" already exists`));
        return;
      }
    }

    const user = await prisma.user.update({
      where: { id: existing.id },
      data: {
        email: email || existing.email,
        firstName: body.name?.givenName || existing.firstName,
        lastName: body.name?.familyName || existing.lastName,
        externalId: body.externalId !== undefined ? body.externalId : existing.externalId,
        active: body.active !== undefined ? body.active !== false : (existing as any).active,
      },
    });

    // Update sync timestamp
    await prisma.scimConfig.update({
      where: { organizationId: orgId },
      data: { lastSyncAt: new Date() },
    });

    securityEventService.logEvent({
      userId: user.id,
      email: user.email,
      eventType: 'scim_user_updated',
      severity: 'info',
      details: { operation: 'PUT', idpType: req.scimOrg!.idpType },
    });

    res.set('Content-Type', 'application/scim+json').json(toScimUser(user as any, SCIM_BASE));
  } catch (error) {
    logger.error('SCIM replace user error:', error);
    res.status(500).set('Content-Type', 'application/scim+json')
      .json(toScimError(500, 'serverUnavailable', 'Internal server error'));
  }
});

// ============================================================================
// PATCH /Users/:id — Partial update
// ============================================================================

router.patch('/:id', async (req: Request, res: Response) => {
  try {
    const orgId = req.scimOrg!.organizationId;
    const body = req.body;

    const existing = await prisma.user.findFirst({
      where: { id: req.params.id, organizationId: orgId },
    });

    if (!existing) {
      res.status(404).set('Content-Type', 'application/scim+json')
        .json(toScimError(404, 'resourceNotFound', `User ${req.params.id} not found`));
      return;
    }

    const operations = body.Operations || body.operations || [];
    if (!Array.isArray(operations) || operations.length === 0) {
      res.status(400).set('Content-Type', 'application/scim+json')
        .json(toScimError(400, 'invalidSyntax', 'Operations array is required'));
      return;
    }

    const updates = applyUserPatchOps(operations);

    // Check email uniqueness if changing
    if (updates.email && updates.email !== existing.email) {
      const emailExists = await prisma.user.findFirst({
        where: { email: updates.email, id: { not: existing.id } },
      });
      if (emailExists) {
        res.status(409).set('Content-Type', 'application/scim+json')
          .json(toScimError(409, 'uniqueness', `userName "${updates.email}" already exists`));
        return;
      }
    }

    // Build Prisma update data (only include changed fields)
    const data: Record<string, unknown> = {};
    if (updates.email !== undefined) data.email = updates.email;
    if (updates.firstName !== undefined) data.firstName = updates.firstName;
    if (updates.lastName !== undefined) data.lastName = updates.lastName;
    if (updates.active !== undefined) data.active = updates.active;
    if (updates.externalId !== undefined) data.externalId = updates.externalId;

    const user = await prisma.user.update({
      where: { id: existing.id },
      data,
    });

    // Update sync timestamp
    await prisma.scimConfig.update({
      where: { organizationId: orgId },
      data: { lastSyncAt: new Date() },
    });

    // Log deactivation specifically
    const eventType = updates.active === false ? 'scim_user_deactivated' : 'scim_user_updated';
    securityEventService.logEvent({
      userId: user.id,
      email: user.email,
      eventType: eventType,
      severity: updates.active === false ? 'warning' : 'info',
      details: { operation: 'PATCH', fields: Object.keys(data), idpType: req.scimOrg!.idpType },
    });

    res.set('Content-Type', 'application/scim+json').json(toScimUser(user as any, SCIM_BASE));
  } catch (error) {
    logger.error('SCIM patch user error:', error);
    res.status(500).set('Content-Type', 'application/scim+json')
      .json(toScimError(500, 'serverUnavailable', 'Internal server error'));
  }
});

// ============================================================================
// DELETE /Users/:id — Hard delete
// ============================================================================

router.delete('/:id', async (req: Request, res: Response) => {
  try {
    const orgId = req.scimOrg!.organizationId;

    const existing = await prisma.user.findFirst({
      where: { id: req.params.id, organizationId: orgId },
    });

    if (!existing) {
      res.status(404).set('Content-Type', 'application/scim+json')
        .json(toScimError(404, 'resourceNotFound', `User ${req.params.id} not found`));
      return;
    }

    // Protect org creator from SCIM deletion
    if (existing.isOrgCreator) {
      res.status(403).set('Content-Type', 'application/scim+json')
        .json(toScimError(403, 'forbidden', 'Cannot delete the organization creator via SCIM'));
      return;
    }

    // Delete cascade: password history, group memberships, then user
    await prisma.$transaction([
      prisma.passwordHistory.deleteMany({ where: { userId: existing.id } }),
      prisma.scimGroupMember.deleteMany({ where: { userId: existing.id } }),
      prisma.user.delete({ where: { id: existing.id } }),
    ]);

    // Update sync timestamp
    await prisma.scimConfig.update({
      where: { organizationId: orgId },
      data: { lastSyncAt: new Date() },
    });

    securityEventService.logEvent({
      email: existing.email,
      eventType: 'scim_user_deleted',
      severity: 'warning',
      details: { userId: existing.id, externalId: existing.externalId, idpType: req.scimOrg!.idpType },
    });

    logger.info(`SCIM user deleted: ${existing.email} (org: ${orgId})`);
    res.status(204).end();
  } catch (error) {
    logger.error('SCIM delete user error:', error);
    res.status(500).set('Content-Type', 'application/scim+json')
      .json(toScimError(500, 'serverUnavailable', 'Internal server error'));
  }
});

export { router as scimUserRoutes };
