// ============================================================================
// Authentication Middleware for Agent Registry Service
// Uses DI factories from @dat/identity-common
// ============================================================================

import { createAuthenticateAPIKey, createOptionalAuth, createRequireOrganizationAdmin } from '@dat/identity-common';
import { prisma } from './prisma.js';
import { sessionStorage } from './session.js';

export const authenticateAPIKey = createAuthenticateAPIKey(prisma, sessionStorage);
export const optionalAuth = createOptionalAuth(authenticateAPIKey);
export const requireOrganizationAdmin = createRequireOrganizationAdmin(prisma);
