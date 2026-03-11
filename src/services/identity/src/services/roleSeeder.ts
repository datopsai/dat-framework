// ============================================================================
// Role Seeder — Seeds system roles (admin/member/viewer) for organizations
// ============================================================================

import { SYSTEM_ROLES } from '@dat/identity-common';

/**
 * Seed system roles for a single organization.
 * Called from signup route after org creation. Idempotent.
 */
export async function seedSystemRoles(prisma: any, orgDid: string): Promise<void> {
  for (const role of SYSTEM_ROLES) {
    try {
      // Upsert: create if doesn't exist, skip if it does
      await prisma.customRole.upsert({
        where: {
          organizationDid_name: { organizationDid: orgDid, name: role.name },
        },
        create: {
          organizationDid: orgDid,
          name: role.name,
          displayName: role.displayName,
          description: role.description,
          permissions: role.permissions,
          isSystem: true,
          priority: role.priority,
        },
        update: {}, // No-op if exists — system roles keep their current permissions
      });
    } catch (error: any) {
      // P2002 = unique constraint violation (race condition) — safe to ignore
      if (error?.code !== 'P2002') {
        console.error(`[RoleSeeder] Failed to seed role "${role.name}" for org ${orgDid}:`, error?.message);
      }
    }
  }
}

/**
 * Seed system roles for all existing organizations that don't have them.
 * Called once on identity service startup. Idempotent.
 */
export async function seedExistingOrgs(prisma: any): Promise<void> {
  try {
    // Find all orgs that don't have any CustomRole records
    const orgsWithoutRoles = await prisma.organization.findMany({
      where: {
        customRoles: { none: {} },
      },
      select: { did: true },
    });

    if (orgsWithoutRoles.length === 0) {
      console.log('[RoleSeeder] All organizations already have roles seeded');
      return;
    }

    console.log(`[RoleSeeder] Seeding system roles for ${orgsWithoutRoles.length} organization(s)...`);

    for (const org of orgsWithoutRoles) {
      await seedSystemRoles(prisma, org.did);
    }

    console.log(`[RoleSeeder] System roles seeded for ${orgsWithoutRoles.length} organization(s)`);
  } catch (error: any) {
    console.error('[RoleSeeder] Failed to seed existing orgs:', error?.message);
  }
}
