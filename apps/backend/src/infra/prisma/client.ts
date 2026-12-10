import { PrismaClient } from '@prisma/client';

/** Uma única conexão por processo. O Prisma lê DATABASE_URL do ambiente. */
export function createPrisma(databaseUrl: string): PrismaClient {
  return new PrismaClient({ datasources: { db: { url: databaseUrl } }, log: ['warn', 'error'] });
}

export type { PrismaClient };
