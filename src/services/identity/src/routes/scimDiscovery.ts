// ============================================================================
// SCIM 2.0 Discovery Endpoints — RFC 7643/7644 Compliant
// ============================================================================
//
// Public endpoints (no auth required — IdPs call these during setup):
//   GET /ServiceProviderConfig — Server capabilities
//   GET /ResourceTypes         — User and Group resource type definitions
//   GET /Schemas               — Full attribute schemas
// ============================================================================

import { Router, Request, Response } from 'express';
import { SCIM_SCHEMAS } from '../services/scimService.js';

const router = Router();

// ============================================================================
// GET /ServiceProviderConfig — Server capabilities
// ============================================================================

router.get('/ServiceProviderConfig', (_req: Request, res: Response) => {
  res.set('Content-Type', 'application/scim+json').json({
    schemas: [SCIM_SCHEMAS.SERVICE_PROVIDER_CONFIG],
    documentationUri: 'https://www.datops.ai/docs/scim',
    patch: {
      supported: true,
    },
    bulk: {
      supported: false,
      maxOperations: 0,
      maxPayloadSize: 0,
    },
    filter: {
      supported: true,
      maxResults: 200,
    },
    changePassword: {
      supported: false,
    },
    sort: {
      supported: true,
    },
    etag: {
      supported: false,
    },
    authenticationSchemes: [
      {
        type: 'oauthbearertoken',
        name: 'OAuth Bearer Token',
        description: 'Authentication scheme using the OAuth Bearer Token Standard (RFC 6750)',
        specUri: 'https://www.rfc-editor.org/info/rfc6750',
        documentationUri: 'https://www.datops.ai/docs/scim#authentication',
        primary: true,
      },
    ],
    meta: {
      resourceType: 'ServiceProviderConfig',
      location: '/api/v1/scim/v2/ServiceProviderConfig',
    },
  });
});

// ============================================================================
// GET /ResourceTypes — User and Group resource type definitions
// ============================================================================

router.get('/ResourceTypes', (_req: Request, res: Response) => {
  res.set('Content-Type', 'application/scim+json').json({
    schemas: [SCIM_SCHEMAS.LIST_RESPONSE],
    totalResults: 2,
    startIndex: 1,
    itemsPerPage: 2,
    Resources: [
      {
        schemas: [SCIM_SCHEMAS.RESOURCE_TYPE],
        id: 'User',
        name: 'User',
        endpoint: '/Users',
        description: 'User Account',
        schema: SCIM_SCHEMAS.USER,
        meta: {
          resourceType: 'ResourceType',
          location: '/api/v1/scim/v2/ResourceTypes/User',
        },
      },
      {
        schemas: [SCIM_SCHEMAS.RESOURCE_TYPE],
        id: 'Group',
        name: 'Group',
        endpoint: '/Groups',
        description: 'Group',
        schema: SCIM_SCHEMAS.GROUP,
        meta: {
          resourceType: 'ResourceType',
          location: '/api/v1/scim/v2/ResourceTypes/Group',
        },
      },
    ],
  });
});

// ============================================================================
// GET /Schemas — Full User and Group attribute schemas
// ============================================================================

router.get('/Schemas', (_req: Request, res: Response) => {
  res.set('Content-Type', 'application/scim+json').json({
    schemas: [SCIM_SCHEMAS.LIST_RESPONSE],
    totalResults: 2,
    startIndex: 1,
    itemsPerPage: 2,
    Resources: [
      // User Schema
      {
        id: SCIM_SCHEMAS.USER,
        name: 'User',
        description: 'User Account',
        attributes: [
          {
            name: 'userName',
            type: 'string',
            multiValued: false,
            required: true,
            caseExact: false,
            mutability: 'readWrite',
            returned: 'default',
            uniqueness: 'server',
            description: 'Unique identifier for the User, typically the email address.',
          },
          {
            name: 'name',
            type: 'complex',
            multiValued: false,
            required: false,
            mutability: 'readWrite',
            returned: 'default',
            subAttributes: [
              {
                name: 'givenName',
                type: 'string',
                multiValued: false,
                required: false,
                mutability: 'readWrite',
                returned: 'default',
              },
              {
                name: 'familyName',
                type: 'string',
                multiValued: false,
                required: false,
                mutability: 'readWrite',
                returned: 'default',
              },
              {
                name: 'formatted',
                type: 'string',
                multiValued: false,
                required: false,
                mutability: 'readOnly',
                returned: 'default',
              },
            ],
          },
          {
            name: 'displayName',
            type: 'string',
            multiValued: false,
            required: false,
            mutability: 'readWrite',
            returned: 'default',
          },
          {
            name: 'emails',
            type: 'complex',
            multiValued: true,
            required: false,
            mutability: 'readWrite',
            returned: 'default',
            subAttributes: [
              { name: 'value', type: 'string', required: true },
              { name: 'type', type: 'string', required: false },
              { name: 'primary', type: 'boolean', required: false },
            ],
          },
          {
            name: 'active',
            type: 'boolean',
            multiValued: false,
            required: false,
            mutability: 'readWrite',
            returned: 'default',
            description: 'A Boolean value indicating whether the User is active.',
          },
          {
            name: 'externalId',
            type: 'string',
            multiValued: false,
            required: false,
            caseExact: true,
            mutability: 'readWrite',
            returned: 'default',
            uniqueness: 'global',
            description: 'An identifier for the resource as defined by the provisioning client.',
          },
        ],
        meta: {
          resourceType: 'Schema',
          location: `/api/v1/scim/v2/Schemas/${SCIM_SCHEMAS.USER}`,
        },
      },
      // Group Schema
      {
        id: SCIM_SCHEMAS.GROUP,
        name: 'Group',
        description: 'Group',
        attributes: [
          {
            name: 'displayName',
            type: 'string',
            multiValued: false,
            required: true,
            mutability: 'readWrite',
            returned: 'default',
            uniqueness: 'server',
          },
          {
            name: 'members',
            type: 'complex',
            multiValued: true,
            required: false,
            mutability: 'readWrite',
            returned: 'default',
            subAttributes: [
              { name: 'value', type: 'string', required: true, description: 'User ID' },
              { name: '$ref', type: 'reference', required: false, description: 'User URI' },
              { name: 'display', type: 'string', required: false, mutability: 'readOnly' },
            ],
          },
          {
            name: 'externalId',
            type: 'string',
            multiValued: false,
            required: false,
            caseExact: true,
            mutability: 'readWrite',
            returned: 'default',
          },
        ],
        meta: {
          resourceType: 'Schema',
          location: `/api/v1/scim/v2/Schemas/${SCIM_SCHEMAS.GROUP}`,
        },
      },
    ],
  });
});

export { router as scimDiscoveryRoutes };
