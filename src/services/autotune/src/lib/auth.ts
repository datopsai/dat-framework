// ============================================================================
// Authentication Middleware for AutoTune Service
// Uses DI factories from @dat/identity-common
// ============================================================================

import { createAuthenticateAPIKey, createOptionalAuth, createRequireOrganizationAdmin } from '@dat/identity-common';
import { prisma } from './prisma.js';
import { sessionStorage } from './session.js';

// Cast prisma as any — autotune doesn't query agentAPIKey/organization tables directly,
// auth middleware only reads session cookies via Redis (same as other services)
export const authenticateAPIKey = createAuthenticateAPIKey(prisma as any, sessionStorage);
export const optionalAuth = createOptionalAuth(authenticateAPIKey);
export const requireOrganizationAdmin = createRequireOrganizationAdmin(prisma as any);
