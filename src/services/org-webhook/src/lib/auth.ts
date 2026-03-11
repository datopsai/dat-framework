// ============================================================================
// Authentication Middleware for Org Webhook Service
// Uses DI factories from @dat/identity-common
// ============================================================================

import { createAuthenticateAPIKey, createOptionalAuth, createRequireOrganizationAdmin, createRequirePermission } from '@dat/identity-common';
import { prisma } from './prisma.js';
import { sessionStorage } from './session.js';

export const authenticateAPIKey = createAuthenticateAPIKey(prisma, sessionStorage);
export const optionalAuth = createOptionalAuth(authenticateAPIKey);
export const requireOrganizationAdmin = createRequireOrganizationAdmin(prisma);

// Fine-grained permission middleware (Phase 3 IAM)
export const requirePermission = createRequirePermission;
