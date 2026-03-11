// ============================================================================
// SCIM 2.0 Group CRUD Routes — RFC 7644 Compliant
// ============================================================================
//
// Endpoints (all require Bearer token auth via scimAuth middleware):
//   GET    /Groups         — List groups with filter, pagination
//   GET    /Groups/:id     — Get single group
//   POST   /Groups         — Create group
//   PUT    /Groups/:id     — Replace group (full)
//   PATCH  /Groups/:id     — Partial update (add/replace/remove members)
//   DELETE /Groups/:id     — Delete group
// ============================================================================

import { Router, Request, Response } from 'express';
import { prisma } from '../lib/prisma.js';
import { logger } from '../index.js';
import { securityEventService } from '../services/securityEvents.js';
import {
  toScimGroup,
  toScimError,
  toScimListResponse,
  applyGroupPatchOps,
  groupFilterToWhere,
  highestRole,
  SCIM_SCHEMAS,
} from '../services/scimService.js';

const router = Router();

const BASE_URL = process.env.BASE_URL || 'https://www.datops.ai';
const SCIM_BASE = `${BASE_URL}/api/v1/scim/v2`;

// ============================================================================
// GET /Groups — List with filter & pagination
// ============================================================================

router.get('/', async (req: Request, res: Response) => {
  try {
    const orgId = req.scimOrg!.organizationId;
    const filterStr = (req.query.filter as string) || '';
    const startIndex = Math.max(1, parseInt(req.query.startIndex as string) || 1);
    const count = Math.min(200, Math.max(1, parseInt(req.query.count as string) || 100));

    const where = groupFilterToWhere(filterStr, orgId);
    const [groups, totalResults] = await Promise.all([
      prisma.scimGroup.findMany({
        where,
        skip: startIndex - 1,
        take: count,
        orderBy: { createdAt: 'asc' },
        include: { members: { include: { user: { select: { email: true } } } } },
      }),
      prisma.scimGroup.count({ where }),
    ]);

    const resources = groups.map((g: any) => toScimGroup(g, SCIM_BASE));
    const response = toScimListResponse(resources, totalResults, startIndex, groups.length);
    res.set('Content-Type', 'application/scim+json').json(response);
  } catch (error) {
    logger.error('SCIM list groups error:', error);
    res.status(500).set('Content-Type', 'application/scim+json')
      .json(toScimError(500, 'serverUnavailable', 'Internal server error'));
  }
});

// ============================================================================
// GET /Groups/:id — Get single group
// ============================================================================

router.get('/:id', async (req: Request, res: Response) => {
  try {
    const orgId = req.scimOrg!.organizationId;
    const group = await prisma.scimGroup.findFirst({
      where: { id: req.params.id, organizationId: orgId },
      include: { members: { include: { user: { select: { email: true } } } } },
    });

    if (!group) {
      res.status(404).set('Content-Type', 'application/scim+json')
        .json(toScimError(404, 'resourceNotFound', `Group ${req.params.id} not found`));
      return;
    }

    res.set('Content-Type', 'application/scim+json').json(toScimGroup(group as any, SCIM_BASE));
  } catch (error) {
    logger.error('SCIM get group error:', error);
    res.status(500).set('Content-Type', 'application/scim+json')
      .json(toScimError(500, 'serverUnavailable', 'Internal server error'));
  }
});

// ============================================================================
// POST /Groups — Create group
// ============================================================================

router.post('/', async (req: Request, res: Response) => {
  try {
    const orgId = req.scimOrg!.organizationId;
    const body = req.body;

    const displayName = body.displayName;
    if (!displayName) {
      res.status(400).set('Content-Type', 'application/scim+json')
        .json(toScimError(400, 'invalidValue', 'displayName is required'));
      return;
    }

    // Check uniqueness within org
    const existing = await prisma.scimGroup.findFirst({
      where: { organizationId: orgId, displayName },
    });
    if (existing) {
      res.status(409).set('Content-Type', 'application/scim+json')
        .json(toScimError(409, 'uniqueness', `Group "${displayName}" already exists`));
      return;
    }

    // Create group
    const group = await prisma.scimGroup.create({
      data: {
        organizationId: orgId,
        displayName,
        externalId: body.externalId || null,
        datRole: 'member', // default role, admin can change via dashboard
      },
    });

    // Add initial members if provided
    if (body.members && Array.isArray(body.members) && body.members.length > 0) {
      const memberIds = body.members
        .map((m: any) => m.value || m)
        .filter((v: unknown) => typeof v === 'string');

      // Verify members belong to org
      const validUsers = await prisma.user.findMany({
        where: { id: { in: memberIds }, organizationId: orgId },
        select: { id: true },
      });
      const validIds = validUsers.map(u => u.id);

      if (validIds.length > 0) {
        await prisma.scimGroupMember.createMany({
          data: validIds.map(userId => ({
            groupId: group.id,
            userId,
          })),
          skipDuplicates: true,
        });

        // Recalculate roles for added members
        await recalculateUserRoles(validIds, orgId);
      }
    }

    // Fetch complete group with members
    const fullGroup = await prisma.scimGroup.findUnique({
      where: { id: group.id },
      include: { members: { include: { user: { select: { email: true } } } } },
    });

    // Update sync timestamp
    await prisma.scimConfig.update({
      where: { organizationId: orgId },
      data: { lastSyncAt: new Date() },
    });

    securityEventService.logEvent({
      eventType: 'scim_group_created',
      severity: 'info',
      details: { groupId: group.id, displayName, idpType: req.scimOrg!.idpType },
    });

    logger.info(`SCIM group created: ${displayName} (org: ${orgId})`);
    res.status(201).set('Content-Type', 'application/scim+json')
      .json(toScimGroup(fullGroup as any, SCIM_BASE));
  } catch (error: any) {
    logger.error('SCIM create group error:', error);
    if (error.code === 'P2002') {
      res.status(409).set('Content-Type', 'application/scim+json')
        .json(toScimError(409, 'uniqueness', 'Group with this name already exists in the organization'));
      return;
    }
    res.status(500).set('Content-Type', 'application/scim+json')
      .json(toScimError(500, 'serverUnavailable', 'Internal server error'));
  }
});

// ============================================================================
// PUT /Groups/:id — Full replace
// ============================================================================

router.put('/:id', async (req: Request, res: Response) => {
  try {
    const orgId = req.scimOrg!.organizationId;
    const body = req.body;

    const existing = await prisma.scimGroup.findFirst({
      where: { id: req.params.id, organizationId: orgId },
      include: { members: true },
    });

    if (!existing) {
      res.status(404).set('Content-Type', 'application/scim+json')
        .json(toScimError(404, 'resourceNotFound', `Group ${req.params.id} not found`));
      return;
    }

    // Update group metadata
    await prisma.scimGroup.update({
      where: { id: existing.id },
      data: {
        displayName: body.displayName || existing.displayName,
        externalId: body.externalId !== undefined ? body.externalId : existing.externalId,
      },
    });

    // Replace members if provided
    if (body.members && Array.isArray(body.members)) {
      const newMemberIds = body.members
        .map((m: any) => m.value || m)
        .filter((v: unknown) => typeof v === 'string');

      // Verify new members belong to org
      const validUsers = await prisma.user.findMany({
        where: { id: { in: newMemberIds }, organizationId: orgId },
        select: { id: true },
      });
      const validNewIds = new Set<string>(validUsers.map(u => u.id));
      const currentIds = new Set<string>((existing as any).members.map((m: any) => m.userId));

      // Remove members not in new list
      const toRemove = [...currentIds].filter(id => !validNewIds.has(id));
      // Add members not in current list
      const toAdd = [...validNewIds].filter(id => !currentIds.has(id));

      if (toRemove.length > 0) {
        await prisma.scimGroupMember.deleteMany({
          where: { groupId: existing.id, userId: { in: toRemove } },
        });
      }

      if (toAdd.length > 0) {
        await prisma.scimGroupMember.createMany({
          data: toAdd.map(userId => ({ groupId: existing.id, userId })),
          skipDuplicates: true,
        });
      }

      // Recalculate roles for all affected users
      const affectedUserIds = [...new Set([...toRemove, ...toAdd])];
      if (affectedUserIds.length > 0) {
        await recalculateUserRoles(affectedUserIds, orgId);
      }
    }

    // Fetch updated group
    const updatedGroup = await prisma.scimGroup.findUnique({
      where: { id: existing.id },
      include: { members: { include: { user: { select: { email: true } } } } },
    });

    // Update sync timestamp
    await prisma.scimConfig.update({
      where: { organizationId: orgId },
      data: { lastSyncAt: new Date() },
    });

    securityEventService.logEvent({
      eventType: 'scim_group_updated',
      severity: 'info',
      details: { groupId: existing.id, operation: 'PUT', idpType: req.scimOrg!.idpType },
    });

    res.set('Content-Type', 'application/scim+json').json(toScimGroup(updatedGroup as any, SCIM_BASE));
  } catch (error) {
    logger.error('SCIM replace group error:', error);
    res.status(500).set('Content-Type', 'application/scim+json')
      .json(toScimError(500, 'serverUnavailable', 'Internal server error'));
  }
});

// ============================================================================
// PATCH /Groups/:id — Partial update (add/remove members)
// ============================================================================

router.patch('/:id', async (req: Request, res: Response) => {
  try {
    const orgId = req.scimOrg!.organizationId;
    const body = req.body;

    const existing = await prisma.scimGroup.findFirst({
      where: { id: req.params.id, organizationId: orgId },
      include: { members: true },
    });

    if (!existing) {
      res.status(404).set('Content-Type', 'application/scim+json')
        .json(toScimError(404, 'resourceNotFound', `Group ${req.params.id} not found`));
      return;
    }

    const operations = body.Operations || body.operations || [];
    if (!Array.isArray(operations) || operations.length === 0) {
      res.status(400).set('Content-Type', 'application/scim+json')
        .json(toScimError(400, 'invalidSyntax', 'Operations array is required'));
      return;
    }

    const patch = applyGroupPatchOps(operations);

    // Update displayName if changed
    if (patch.displayNameUpdate) {
      await prisma.scimGroup.update({
        where: { id: existing.id },
        data: { displayName: patch.displayNameUpdate },
      });
    }

    // Verify add members belong to org
    let validAddIds: string[] = [];
    if (patch.add.length > 0) {
      const validUsers = await prisma.user.findMany({
        where: { id: { in: patch.add }, organizationId: orgId },
        select: { id: true },
      });
      validAddIds = validUsers.map(u => u.id);

      if (validAddIds.length > 0) {
        await prisma.scimGroupMember.createMany({
          data: validAddIds.map(userId => ({ groupId: existing.id, userId })),
          skipDuplicates: true,
        });
      }
    }

    // Remove members
    if (patch.remove.length > 0) {
      await prisma.scimGroupMember.deleteMany({
        where: { groupId: existing.id, userId: { in: patch.remove } },
      });
    }

    // Recalculate roles for affected users
    const affectedUserIds = [...new Set([...validAddIds, ...patch.remove])];
    if (affectedUserIds.length > 0) {
      await recalculateUserRoles(affectedUserIds, orgId);
    }

    // Fetch updated group
    const updatedGroup = await prisma.scimGroup.findUnique({
      where: { id: existing.id },
      include: { members: { include: { user: { select: { email: true } } } } },
    });

    // Update sync timestamp
    await prisma.scimConfig.update({
      where: { organizationId: orgId },
      data: { lastSyncAt: new Date() },
    });

    securityEventService.logEvent({
      eventType: 'scim_group_updated',
      severity: 'info',
      details: {
        groupId: existing.id,
        operation: 'PATCH',
        membersAdded: validAddIds.length,
        membersRemoved: patch.remove.length,
        idpType: req.scimOrg!.idpType,
      },
    });

    res.set('Content-Type', 'application/scim+json').json(toScimGroup(updatedGroup as any, SCIM_BASE));
  } catch (error) {
    logger.error('SCIM patch group error:', error);
    res.status(500).set('Content-Type', 'application/scim+json')
      .json(toScimError(500, 'serverUnavailable', 'Internal server error'));
  }
});

// ============================================================================
// DELETE /Groups/:id — Delete group
// ============================================================================

router.delete('/:id', async (req: Request, res: Response) => {
  try {
    const orgId = req.scimOrg!.organizationId;

    const existing = await prisma.scimGroup.findFirst({
      where: { id: req.params.id, organizationId: orgId },
      include: { members: true },
    });

    if (!existing) {
      res.status(404).set('Content-Type', 'application/scim+json')
        .json(toScimError(404, 'resourceNotFound', `Group ${req.params.id} not found`));
      return;
    }

    // Collect affected user IDs before deleting
    const affectedUserIds = existing.members.map(m => m.userId);

    // Delete group (cascade deletes memberships via onDelete: Cascade)
    await prisma.scimGroup.delete({ where: { id: existing.id } });

    // Recalculate roles for users who were in this group
    if (affectedUserIds.length > 0) {
      await recalculateUserRoles(affectedUserIds, orgId);
    }

    // Update sync timestamp
    await prisma.scimConfig.update({
      where: { organizationId: orgId },
      data: { lastSyncAt: new Date() },
    });

    securityEventService.logEvent({
      eventType: 'scim_group_deleted',
      severity: 'warning',
      details: {
        groupId: existing.id,
        displayName: existing.displayName,
        memberCount: existing.members.length,
        idpType: req.scimOrg!.idpType,
      },
    });

    logger.info(`SCIM group deleted: ${existing.displayName} (org: ${orgId})`);
    res.status(204).end();
  } catch (error) {
    logger.error('SCIM delete group error:', error);
    res.status(500).set('Content-Type', 'application/scim+json')
      .json(toScimError(500, 'serverUnavailable', 'Internal server error'));
  }
});

// ============================================================================
// Role Recalculation Helper
// ============================================================================
// When a user's group membership changes, recalculate their effective DAT role
// based on the highest role across all their SCIM groups. Falls back to the
// ScimConfig.defaultRole if the user is no longer in any group.
// ============================================================================

async function recalculateUserRoles(userIds: string[], orgId: string): Promise<void> {
  try {
    const scimConfig = await prisma.scimConfig.findUnique({
      where: { organizationId: orgId },
      select: { defaultRole: true },
    });
    const defaultRole = scimConfig?.defaultRole || 'member';

    // Resolve org DID for CustomRole priority-based role resolution
    const org = await prisma.organization.findUnique({
      where: { id: orgId },
      select: { did: true },
    });

    for (const userId of userIds) {
      // Find all groups this user belongs to
      const memberships = await prisma.scimGroupMember.findMany({
        where: { userId },
        include: { group: { select: { datRole: true } } },
      });

      let newRole: string;
      if (memberships.length === 0) {
        newRole = defaultRole;
      } else {
        const roles = memberships.map((m: any) => m.group.datRole);

        // Use CustomRole priority for resolution when available
        if (org) {
          newRole = await highestRoleByPriority(roles, org.did);
        } else {
          newRole = highestRole(roles);
        }
      }

      // Validate that the resolved role exists as a CustomRole, fall back to 'member'
      let validatedRole = newRole;
      if (org) {
        const customRole = await prisma.customRole.findUnique({
          where: { organizationDid_name: { organizationDid: org.did, name: newRole } },
        });
        if (!customRole) validatedRole = 'member';
      }

      // Only update if the user is SCIM-managed (don't override manual role assignments)
      await prisma.user.updateMany({
        where: { id: userId, scimManaged: true },
        data: { role: validatedRole, roleName: validatedRole },
      });
    }
  } catch (error) {
    logger.error('Failed to recalculate user roles:', error);
  }
}

/**
 * Resolve highest role using CustomRole priority from DB.
 * Falls back to highestRole() if CustomRole lookup fails.
 */
async function highestRoleByPriority(roles: string[], orgDid: string): Promise<string> {
  try {
    const customRoles = await prisma.customRole.findMany({
      where: { organizationDid: orgDid, name: { in: roles } },
      select: { name: true, priority: true },
    });

    if (customRoles.length === 0) return highestRole(roles);

    let best = customRoles[0];
    for (const cr of customRoles) {
      if (cr.priority > best.priority) best = cr;
    }
    return best.name;
  } catch {
    return highestRole(roles);
  }
}

export { router as scimGroupRoutes };
