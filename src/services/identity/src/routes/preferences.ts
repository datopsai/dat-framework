// ============================================================================
// User Preferences Routes
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authenticateAPIKey } from '../middleware/auth.js';
import { DATError, ErrorCodes } from '../middleware/errorHandler.js';
import { prisma } from '../lib/prisma.js';

const router = Router();

// ============================================================================
// Default Preferences
// ============================================================================

const DEFAULT_PREFERENCES = {
  emailNotifications: true,
  securityAlerts: true,
  weeklyReports: false,
  rateLimiting: true,
  requestLogging: true,
  webhookEvents: false,
  twoFactor: false,
  sessionTimeout: '60',
  ipWhitelist: false,
  theme: 'dark',
  compactMode: false,
  showDids: false,
};

// ============================================================================
// Validation Schema
// ============================================================================

const PreferencesSchema = z.object({
  emailNotifications: z.boolean().optional(),
  securityAlerts: z.boolean().optional(),
  weeklyReports: z.boolean().optional(),
  rateLimiting: z.boolean().optional(),
  requestLogging: z.boolean().optional(),
  webhookEvents: z.boolean().optional(),
  twoFactor: z.boolean().optional(),
  sessionTimeout: z.enum(['15', '30', '60', '120', '480', '0']).optional(),
  ipWhitelist: z.boolean().optional(),
  theme: z.enum(['dark', 'light', 'system']).optional(),
  compactMode: z.boolean().optional(),
  showDids: z.boolean().optional(),
  timezone: z.string().max(50).optional(), // IANA timezone e.g. "America/New_York"
}).strict();

// ============================================================================
// Helper: Resolve User ID from Request
// ============================================================================

async function resolveUserId(req: Request): Promise<string> {
  // 1. If userId was attached by session key auth
  if (req.userId) {
    return req.userId;
  }

  // 2. Fall back to looking up the admin user of the organization
  if (req.organizationDid) {
    const org = await prisma.organization.findUnique({
      where: { did: req.organizationDid },
      include: {
        users: {
          select: { id: true, role: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    if (org) {
      const adminUser = org.users.find((u: { role: string }) => u.role === 'admin') || org.users[0];
      if (adminUser) {
        return adminUser.id;
      }
    }
  }

  throw new DATError(
    ErrorCodes.UNAUTHORIZED,
    'Could not determine user identity',
    401
  );
}

// ============================================================================
// GET /api/v1/auth/preferences — Get current user's preferences
// ============================================================================

router.get(
  '/',
  authenticateAPIKey,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = await resolveUserId(req);

      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { preferences: true, timezone: true },
      });

      if (!user) {
        throw new DATError(
          ErrorCodes.UNAUTHORIZED,
          'User not found',
          404
        );
      }

      // Merge stored preferences with defaults
      const preferences = {
        ...DEFAULT_PREFERENCES,
        ...(user.preferences as Record<string, unknown> || {}),
        timezone: user.timezone || '',
      };

      res.json({
        success: true,
        data: { preferences },
      });
    } catch (error) {
      next(error);
    }
  }
);

// ============================================================================
// PUT /api/v1/auth/preferences — Update current user's preferences
// ============================================================================

router.put(
  '/',
  authenticateAPIKey,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = await resolveUserId(req);
      const input = PreferencesSchema.parse(req.body);

      // Get existing preferences
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { preferences: true },
      });

      if (!user) {
        throw new DATError(
          ErrorCodes.UNAUTHORIZED,
          'User not found',
          404
        );
      }

      // Merge existing + new input (exclude timezone from JSON — stored as first-class field)
      const { timezone: tzInput, ...prefsInput } = input;
      const existingPrefs = (user.preferences as Record<string, unknown>) || {};
      const updatedPreferences = { ...existingPrefs, ...prefsInput };

      // Save to database (timezone as first-class User field, rest in preferences JSON)
      const updateData: Record<string, unknown> = { preferences: updatedPreferences };
      if (tzInput !== undefined) {
        updateData.timezone = tzInput || null; // empty string → null
      }
      await prisma.user.update({
        where: { id: userId },
        data: updateData,
      });

      // Return full preferences merged with defaults
      const preferences = {
        ...DEFAULT_PREFERENCES,
        ...updatedPreferences,
      };

      res.json({
        success: true,
        data: { preferences },
      });
    } catch (error) {
      next(error);
    }
  }
);

// ============================================================================
// DELETE /api/v1/auth/preferences — Reset preferences to defaults
// ============================================================================

router.delete(
  '/',
  authenticateAPIKey,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = await resolveUserId(req);

      await prisma.user.update({
        where: { id: userId },
        data: { preferences: null },
      });

      res.json({
        success: true,
        data: {
          preferences: DEFAULT_PREFERENCES,
          message: 'Preferences reset to defaults',
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

export { router as preferencesRoutes };
