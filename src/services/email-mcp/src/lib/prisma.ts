// ============================================================================
// Prisma Client Singleton — PrismaPg adapter pattern
// ============================================================================

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, Prisma } from '../generated/prisma/client';

const connectionString = process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/dat_email_mcp';

const adapter = new PrismaPg({ connectionString });

export const prisma = new PrismaClient({ adapter });
export { Prisma };
export type { PrismaClient };
