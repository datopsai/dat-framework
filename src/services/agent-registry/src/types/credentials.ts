// ============================================================================
// DAT Identity Service - Credential Types
// ============================================================================

import { z } from 'zod';

// ============================================================================
// Enums
// ============================================================================

export const CredentialType = {
  API_KEY: 'api_key',
  OAUTH_CLIENT: 'oauth_client',
  OAUTH_TOKEN: 'oauth_token',
  WEBHOOK_SECRET: 'webhook_secret',
  CERTIFICATE: 'certificate',
  JWT_SIGNING_KEY: 'jwt_signing_key',
} as const;

export type CredentialType = (typeof CredentialType)[keyof typeof CredentialType];

export const CredentialStatus = {
  ACTIVE: 'active',
  ROTATED: 'rotated',
  REVOKED: 'revoked',
  EXPIRED: 'expired',
} as const;

export type CredentialStatus = (typeof CredentialStatus)[keyof typeof CredentialStatus];

// ============================================================================
// Zod Schemas
// ============================================================================

export const createCredentialSchema = z.object({
  type: z.enum(['api_key', 'oauth_client', 'oauth_token', 'webhook_secret', 'certificate', 'jwt_signing_key']),
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  scopes: z.array(z.string()).default([]),
  allowedIPs: z.array(z.string().ip()).default([]),
  allowedOrigins: z.array(z.string().url()).default([]),
  expiresAt: z.string().datetime().optional(),
  metadata: z.record(z.any()).optional(),
});

export const updateCredentialSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(500).optional(),
  scopes: z.array(z.string()).optional(),
  allowedIPs: z.array(z.string().ip()).optional(),
  allowedOrigins: z.array(z.string().url()).optional(),
  metadata: z.record(z.any()).optional(),
});

export const rotateCredentialSchema = z.object({
  reason: z.string().max(500).optional(),
  expiresAt: z.string().datetime().optional(),
});

export const revokeCredentialSchema = z.object({
  reason: z.string().max(500).optional(),
});

// ============================================================================
// TypeScript Interfaces
// ============================================================================

export interface Credential {
  id: string;
  agentDid: string;
  organizationDid: string;
  type: CredentialType;
  name: string;
  description?: string;
  credentialHash: string;
  encryptedData?: string;
  scopes: string[];
  allowedIPs: string[];
  allowedOrigins: string[];
  status: CredentialStatus;
  expiresAt?: Date;
  lastUsedAt?: Date;
  rotatedAt?: Date;
  revokedAt?: Date;
  revokedBy?: string;
  revokeReason?: string;
  previousId?: string;
  metadata?: Record<string, any>;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateCredentialInput {
  type: CredentialType;
  name: string;
  description?: string;
  scopes?: string[];
  allowedIPs?: string[];
  allowedOrigins?: string[];
  expiresAt?: string;
  metadata?: Record<string, any>;
}

export interface UpdateCredentialInput {
  name?: string;
  description?: string;
  scopes?: string[];
  allowedIPs?: string[];
  allowedOrigins?: string[];
  metadata?: Record<string, any>;
}

export interface RotateCredentialInput {
  reason?: string;
  expiresAt?: string;
}

export interface RevokeCredentialInput {
  reason?: string;
}

export interface CredentialResponse {
  id: string;
  type: CredentialType;
  name: string;
  description?: string;
  scopes: string[];
  allowedIPs: string[];
  allowedOrigins: string[];
  status: CredentialStatus;
  expiresAt?: string;
  lastUsedAt?: string;
  createdAt: string;
  // Note: credential value is only returned on creation
  credential?: string;
}

export interface CredentialListResponse {
  credentials: CredentialResponse[];
  total: number;
  page: number;
  limit: number;
}
