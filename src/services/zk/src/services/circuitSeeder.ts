// ============================================================================
// Circuit Seeder — Auto-seed VerificationKey records from bundled artifacts
// ============================================================================

import { readFileSync, existsSync } from 'fs';
import { resolve } from 'path';
import type { PrismaClient } from '../lib/prisma.js';
import { logger } from '../index.js';

// Circuit definitions to seed
const CIRCUITS = [
  {
    circuitId: 'trust_threshold',
    circuitName: 'Trust Threshold',
    circuitVersion: '1.0.0',
    dir: 'trust_threshold',
  },
  {
    circuitId: 'org_membership',
    circuitName: 'Organization Membership',
    circuitVersion: '1.0.0',
    dir: 'org_membership',
  },
];

// Base path for circuit artifacts (container-local)
const CIRCUITS_BASE = process.env.CIRCUITS_BASE_PATH || resolve(process.cwd(), 'circuits');

export async function seedCircuits(prisma: PrismaClient): Promise<void> {
  for (const circuit of CIRCUITS) {
    try {
      // Check if already seeded
      const existing = await prisma.verificationKey.findUnique({
        where: { circuitId: circuit.circuitId },
      });

      if (existing) {
        logger.debug(`Circuit ${circuit.circuitId} already seeded, skipping`);
        continue;
      }

      // Resolve artifact paths
      const buildDir = resolve(CIRCUITS_BASE, circuit.dir, 'build');
      const vkeyPath = resolve(buildDir, 'verification_key.json');
      const wasmPath = resolve(buildDir, 'circuit_js', 'circuit.wasm');
      const zkeyPath = resolve(buildDir, 'circuit_final.zkey');

      // Verify all artifacts exist
      if (!existsSync(vkeyPath)) {
        logger.warn(`Verification key not found for ${circuit.circuitId}: ${vkeyPath}`);
        continue;
      }
      if (!existsSync(wasmPath)) {
        logger.warn(`WASM not found for ${circuit.circuitId}: ${wasmPath}`);
        continue;
      }
      if (!existsSync(zkeyPath)) {
        logger.warn(`zkey not found for ${circuit.circuitId}: ${zkeyPath}`);
        continue;
      }

      // Read verification key JSON
      const vkeyJson = JSON.parse(readFileSync(vkeyPath, 'utf8'));

      // Insert into database
      await prisma.verificationKey.create({
        data: {
          circuitId: circuit.circuitId,
          circuitName: circuit.circuitName,
          circuitVersion: circuit.circuitVersion,
          verificationKey: vkeyJson,
          wasmPath,
          zkeyPath,
          status: 'active',
          contributorCount: 1, // dev ceremony
        },
      });

      logger.info(`Seeded circuit: ${circuit.circuitId} (${circuit.circuitName} v${circuit.circuitVersion})`);
    } catch (err: any) {
      logger.error(`Failed to seed circuit ${circuit.circuitId}: ${err.message}`);
    }
  }
}
