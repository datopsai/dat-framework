// ============================================================================
// Prisma Client Singleton — PrismaPg adapter pattern
// ============================================================================

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, Prisma } from '../generated/prisma/client.js';

const connectionString = process.env.DATABASE_URL!;

const adapter = new PrismaPg({ connectionString });

export const prisma = new PrismaClient({ adapter });
export { Prisma };
export type { PrismaClient };
