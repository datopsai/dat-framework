import { PrismaClient, Prisma } from '../generated/prisma/client.js';
import { PrismaPg } from '@prisma/adapter-pg';

const connectionString = process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/dat_escrow';

const adapter = new PrismaPg({ connectionString });

export const prisma = new PrismaClient({ adapter });
export { Prisma };
export type { PrismaClient };
export type { PrismaClient as PrismaClientType };
