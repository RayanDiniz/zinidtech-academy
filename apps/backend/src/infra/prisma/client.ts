import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

/** Uma única conexão (pool) por processo. No Prisma 7 a conexão é feita pelo adaptador do driver `pg`. */
export function createPrisma(databaseUrl: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }), log: ['warn', 'error'] });
}

export type { PrismaClient };
