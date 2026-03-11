// ============================================================================
// SCIM 2.0 Combined Router
// ============================================================================
//
// Aggregates all SCIM sub-routes under /api/v1/scim/v2:
//   /ServiceProviderConfig, /ResourceTypes, /Schemas  — public discovery (no auth)
//   /Users/*                                          — protected (Bearer token)
//   /Groups/*                                         — protected (Bearer token)
// ============================================================================

import { Router } from 'express';
import { verifyScimToken } from '../middleware/scimAuth.js';
import { scimDiscoveryRoutes } from './scimDiscovery.js';
import { scimUserRoutes } from './scimUsers.js';
import { scimGroupRoutes } from './scimGroups.js';

const router = Router();

// Discovery endpoints — no auth (IdPs call these during setup)
router.use('/', scimDiscoveryRoutes);

// Protected endpoints — require Bearer token
router.use('/Users', verifyScimToken, scimUserRoutes);
router.use('/Groups', verifyScimToken, scimGroupRoutes);

export { router as scimRoutes };
