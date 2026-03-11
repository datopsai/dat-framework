// ============================================================================
// @dat/identity-common — Shared middleware and utilities
// ============================================================================

// Error handling
export {
  DATError,
  ErrorCodes,
  createErrorHandler,
  notFoundHandler,
} from './errors.js';

// Authentication
export {
  createAuthenticateAPIKey,
  createOptionalAuth,
  createRequireOrganizationAdmin,
  createRequireRole,
  generateCSRFToken,
  verifyCSRFToken,
  csrfProtection,
} from './auth.js';

export type {
  SessionKeyData,
  SessionStorage,
  AuthPrismaClient,
} from './auth.js';

// Security middleware
export {
  pathTraversalProtection,
  securityHeaders,
  sanitizeRequest,
  blockDangerousMethods,
  getSecureCookieOptions,
  setSecureSessionCookie,
  clearSecureSessionCookie,
  getClientIP,
  validateRequestSize,
} from './security.js';

export type { SecureCookieOptions } from './security.js';

// Scopes
export {
  SCOPES,
  ALL_SCOPES,
  expandLegacyPermissions,
  hasRequiredScopes,
  requireScopes,
} from './scopes.js';

export type { Scope } from './scopes.js';

// Permissions (Fine-Grained RBAC)
export {
  PERMISSION_CATALOG,
  ALL_PERMISSIONS,
  SYSTEM_ROLES,
  hasPermission,
  hasAnyPermission,
  hasAllPermissions,
  validatePermissions,
  resolvePermissions,
  invalidateRoleCache,
  createRequirePermission,
} from './permissions.js';

export type {
  PermissionDef,
  SystemRoleDef,
  PermissionResolver,
} from './permissions.js';
