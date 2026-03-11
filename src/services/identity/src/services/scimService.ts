// ============================================================================
// SCIM 2.0 Service — Converters, PATCH Parser, Filter-to-Prisma
// ============================================================================
//
// Shared utilities for SCIM User and Group endpoints.
// - toScimUser / toScimGroup: Prisma model → SCIM JSON
// - toScimError / toScimListResponse: Response builders
// - applyUserPatchOps / applyGroupPatchOps: SCIM PATCH operation handlers
// - filterToWhere: SCIM filter string → Prisma where clause
// - recalculateUserRole: Multi-group role resolution
// ============================================================================

import { parse as parseFilter } from 'scim2-parse-filter';
import { logger } from '../index.js';

// ============================================================================
// SCIM Schema URIs
// ============================================================================

export const SCIM_SCHEMAS = {
  USER: 'urn:ietf:params:scim:schemas:core:2.0:User',
  GROUP: 'urn:ietf:params:scim:schemas:core:2.0:Group',
  LIST_RESPONSE: 'urn:ietf:params:scim:api:messages:2.0:ListResponse',
  PATCH_OP: 'urn:ietf:params:scim:api:messages:2.0:PatchOp',
  ERROR: 'urn:ietf:params:scim:api:messages:2.0:Error',
  SERVICE_PROVIDER_CONFIG: 'urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig',
  RESOURCE_TYPE: 'urn:ietf:params:scim:schemas:core:2.0:ResourceType',
  SCHEMA: 'urn:ietf:params:scim:schemas:core:2.0:Schema',
};

// ============================================================================
// Role Hierarchy
// ============================================================================

const ROLE_RANK: Record<string, number> = { viewer: 1, member: 2, admin: 3 };

export function highestRole(roles: string[]): string {
  let best = 'viewer';
  let bestRank = 0;
  for (const role of roles) {
    const rank = ROLE_RANK[role] || 0;
    if (rank > bestRank) {
      bestRank = rank;
      best = role;
    }
  }
  return best;
}

// ============================================================================
// Prisma User → SCIM User JSON
// ============================================================================

interface PrismaUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  externalId?: string | null;
  active?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export function toScimUser(user: PrismaUser, baseUrl: string): Record<string, unknown> {
  return {
    schemas: [SCIM_SCHEMAS.USER],
    id: user.id,
    externalId: user.externalId || undefined,
    userName: user.email,
    name: {
      givenName: user.firstName,
      familyName: user.lastName,
      formatted: `${user.firstName} ${user.lastName}`,
    },
    displayName: `${user.firstName} ${user.lastName}`,
    emails: [
      {
        value: user.email,
        type: 'work',
        primary: true,
      },
    ],
    active: user.active !== false,
    meta: {
      resourceType: 'User',
      created: user.createdAt.toISOString(),
      lastModified: user.updatedAt.toISOString(),
      location: `${baseUrl}/Users/${user.id}`,
    },
  };
}

// ============================================================================
// Prisma ScimGroup → SCIM Group JSON
// ============================================================================

interface PrismaGroupMember {
  userId: string;
  user?: { email: string };
}

interface PrismaGroup {
  id: string;
  externalId?: string | null;
  displayName: string;
  createdAt: Date;
  updatedAt: Date;
  members?: PrismaGroupMember[];
}

export function toScimGroup(group: PrismaGroup, baseUrl: string): Record<string, unknown> {
  const members = (group.members || []).map((m: PrismaGroupMember) => ({
    value: m.userId,
    $ref: `${baseUrl}/Users/${m.userId}`,
    display: m.user?.email || m.userId,
  }));

  return {
    schemas: [SCIM_SCHEMAS.GROUP],
    id: group.id,
    externalId: group.externalId || undefined,
    displayName: group.displayName,
    members,
    meta: {
      resourceType: 'Group',
      created: group.createdAt.toISOString(),
      lastModified: group.updatedAt.toISOString(),
      location: `${baseUrl}/Groups/${group.id}`,
    },
  };
}

// ============================================================================
// SCIM Error Response
// ============================================================================

export function toScimError(status: number, scimType?: string, detail?: string): Record<string, unknown> {
  return {
    schemas: [SCIM_SCHEMAS.ERROR],
    status,
    ...(scimType && { scimType }),
    ...(detail && { detail }),
  };
}

// ============================================================================
// SCIM ListResponse
// ============================================================================

export function toScimListResponse(
  resources: Record<string, unknown>[],
  totalResults: number,
  startIndex: number,
  itemsPerPage: number,
): Record<string, unknown> {
  return {
    schemas: [SCIM_SCHEMAS.LIST_RESPONSE],
    totalResults,
    startIndex,
    itemsPerPage,
    Resources: resources,
  };
}

// ============================================================================
// SCIM PATCH Operations — User
// ============================================================================

interface PatchOperation {
  op: string;
  path?: string;
  value?: unknown;
}

interface UserPatchResult {
  email?: string;
  firstName?: string;
  lastName?: string;
  active?: boolean;
  externalId?: string | null;
}

export function applyUserPatchOps(operations: PatchOperation[]): UserPatchResult {
  const updates: UserPatchResult = {};

  for (const op of operations) {
    const opType = op.op.toLowerCase();
    const path = (op.path || '').toLowerCase();

    if (opType === 'replace' || opType === 'add') {
      switch (path) {
        case 'active':
          updates.active = op.value === true || op.value === 'true';
          break;
        case 'username':
        case 'emails[type eq "work"].value':
        case 'emails[type eq \\"work\\"].value':
          if (typeof op.value === 'string') updates.email = op.value;
          break;
        case 'name.givenname':
          if (typeof op.value === 'string') updates.firstName = op.value;
          break;
        case 'name.familyname':
          if (typeof op.value === 'string') updates.lastName = op.value;
          break;
        case 'name':
          if (op.value && typeof op.value === 'object') {
            const nameObj = op.value as Record<string, string>;
            if (nameObj.givenName) updates.firstName = nameObj.givenName;
            if (nameObj.familyName) updates.lastName = nameObj.familyName;
          }
          break;
        case 'displayname': {
          if (typeof op.value === 'string') {
            const parts = op.value.split(' ');
            updates.firstName = parts[0] || '';
            updates.lastName = parts.slice(1).join(' ') || '';
          }
          break;
        }
        case 'externalid':
          updates.externalId = typeof op.value === 'string' ? op.value : null;
          break;
        case 'emails': {
          // Handle array: [{ value, type, primary }]
          if (Array.isArray(op.value) && op.value.length > 0) {
            const primary = op.value.find((e: any) => e.primary) || op.value[0];
            if (primary?.value) updates.email = primary.value;
          }
          break;
        }
        default:
          // No path specified — value is an object with attribute names (Azure AD style)
          if (!path && op.value && typeof op.value === 'object') {
            const obj = op.value as Record<string, unknown>;
            if ('active' in obj) updates.active = obj.active === true || obj.active === 'true';
            if ('userName' in obj && typeof obj.userName === 'string') updates.email = obj.userName;
            if ('name' in obj && typeof obj.name === 'object' && obj.name) {
              const n = obj.name as Record<string, string>;
              if (n.givenName) updates.firstName = n.givenName;
              if (n.familyName) updates.lastName = n.familyName;
            }
          }
          break;
      }
    } else if (opType === 'remove') {
      switch (path) {
        case 'externalid':
          updates.externalId = null;
          break;
        // Other remove operations are generally no-ops for required fields
      }
    }
  }

  return updates;
}

// ============================================================================
// SCIM PATCH Operations — Group Members
// ============================================================================

export interface GroupMemberPatch {
  add: string[]; // user IDs to add
  remove: string[]; // user IDs to remove
  displayNameUpdate?: string;
}

export function applyGroupPatchOps(operations: PatchOperation[]): GroupMemberPatch {
  const result: GroupMemberPatch = { add: [], remove: [] };

  for (const op of operations) {
    const opType = op.op.toLowerCase();
    const path = (op.path || '').toLowerCase();

    if (path === 'displayname' || path === 'displayName') {
      if (opType === 'replace' && typeof op.value === 'string') {
        result.displayNameUpdate = op.value;
      }
      continue;
    }

    if (path.startsWith('members') || path === '') {
      if (opType === 'add') {
        const members = extractMemberIds(op.value);
        result.add.push(...members);
      } else if (opType === 'remove') {
        // Path format: members[value eq "userId"]
        const match = path.match(/members\[value\s+eq\s+"([^"]+)"\]/i);
        if (match) {
          result.remove.push(match[1]);
        } else if (Array.isArray(op.value)) {
          result.remove.push(...extractMemberIds(op.value));
        }
      } else if (opType === 'replace') {
        // Full member list replacement — treat as "remove all, then add these"
        // We handle this at the route level by diffing current vs new members
        const members = extractMemberIds(op.value);
        result.add.push(...members);
      }
    }
  }

  return result;
}

function extractMemberIds(value: unknown): string[] {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value
      .map((v: any) => v.value || v)
      .filter((v: unknown) => typeof v === 'string');
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.value === 'string') return [obj.value];
  }
  return [];
}

// ============================================================================
// SCIM Filter → Prisma Where Clause
// ============================================================================

interface PrismaWhere {
  [key: string]: unknown;
}

// SCIM attribute name → Prisma field mapping
const SCIM_TO_PRISMA_FIELD: Record<string, string> = {
  'username': 'email',
  'externalid': 'externalId',
  'name.givenname': 'firstName',
  'name.familyname': 'lastName',
  'displayname': '_displayName', // special handling
  'active': 'active',
  'emails.value': 'email',
  'emails[type eq "work"].value': 'email',
};

export function filterToWhere(filterStr: string, organizationId: string): PrismaWhere {
  const where: PrismaWhere = { organizationId };

  if (!filterStr || !filterStr.trim()) return where;

  try {
    const ast = parseFilter(filterStr);
    const condition = astToWhere(ast);
    return { ...where, ...condition };
  } catch (error) {
    logger.warn('Failed to parse SCIM filter:', { filter: filterStr, error });
    // Return just org-scoped query on parse failure
    return where;
  }
}

function astToWhere(node: any): PrismaWhere {
  if (!node) return {};

  // Logical operators
  if (node.op === 'and') {
    const left = astToWhere(node.left);
    const right = astToWhere(node.right);
    return { AND: [left, right] };
  }
  if (node.op === 'or') {
    const left = astToWhere(node.left);
    const right = astToWhere(node.right);
    return { OR: [left, right] };
  }
  if (node.op === 'not') {
    const inner = astToWhere(node.filter);
    return { NOT: inner };
  }

  // Comparison operators
  const attrPath = (node.attrPath || '').toLowerCase();
  const prismaField = SCIM_TO_PRISMA_FIELD[attrPath];
  const compValue = node.compValue;
  const operator = (node.op || '').toLowerCase();

  if (!prismaField) return {};

  // Special handling for displayName (spans firstName + lastName)
  if (prismaField === '_displayName') {
    return handleDisplayNameFilter(operator, compValue);
  }

  // Boolean handling for 'active'
  if (prismaField === 'active') {
    const boolVal = compValue === 'true' || compValue === true;
    return { [prismaField]: operator === 'eq' ? boolVal : !boolVal };
  }

  // String comparison operators
  switch (operator) {
    case 'eq':
      return { [prismaField]: { equals: compValue, mode: 'insensitive' } };
    case 'ne':
      return { [prismaField]: { not: { equals: compValue, mode: 'insensitive' } } };
    case 'co':
      return { [prismaField]: { contains: compValue, mode: 'insensitive' } };
    case 'sw':
      return { [prismaField]: { startsWith: compValue, mode: 'insensitive' } };
    case 'ew':
      return { [prismaField]: { endsWith: compValue, mode: 'insensitive' } };
    case 'pr':
      return { [prismaField]: { not: null } };
    default:
      return {};
  }
}

function handleDisplayNameFilter(operator: string, value: string): PrismaWhere {
  switch (operator) {
    case 'eq': {
      const parts = (value || '').split(' ');
      if (parts.length >= 2) {
        return {
          AND: [
            { firstName: { equals: parts[0], mode: 'insensitive' } },
            { lastName: { equals: parts.slice(1).join(' '), mode: 'insensitive' } },
          ],
        };
      }
      return {
        OR: [
          { firstName: { equals: value, mode: 'insensitive' } },
          { lastName: { equals: value, mode: 'insensitive' } },
        ],
      };
    }
    case 'co':
      return {
        OR: [
          { firstName: { contains: value, mode: 'insensitive' } },
          { lastName: { contains: value, mode: 'insensitive' } },
        ],
      };
    case 'sw':
      return {
        OR: [
          { firstName: { startsWith: value, mode: 'insensitive' } },
          { lastName: { startsWith: value, mode: 'insensitive' } },
        ],
      };
    default:
      return {};
  }
}

// ============================================================================
// Group Filter → Prisma Where
// ============================================================================

export function groupFilterToWhere(filterStr: string, organizationId: string): PrismaWhere {
  const where: PrismaWhere = { organizationId };

  if (!filterStr || !filterStr.trim()) return where;

  try {
    const ast = parseFilter(filterStr) as any;
    const attrPath = (ast.attrPath || '').toLowerCase();
    const operator = (ast.op || '').toLowerCase();
    const value = ast.compValue;

    if (attrPath === 'displayname') {
      switch (operator) {
        case 'eq':
          return { ...where, displayName: { equals: value, mode: 'insensitive' } };
        case 'co':
          return { ...where, displayName: { contains: value, mode: 'insensitive' } };
        case 'sw':
          return { ...where, displayName: { startsWith: value, mode: 'insensitive' } };
      }
    }
    if (attrPath === 'externalid' && operator === 'eq') {
      return { ...where, externalId: value };
    }
  } catch (error) {
    logger.warn('Failed to parse SCIM group filter:', { filter: filterStr, error });
  }

  return where;
}
