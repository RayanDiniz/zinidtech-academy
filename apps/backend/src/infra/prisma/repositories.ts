import type { PrismaClient } from '@prisma/client';
import type { HealthRepository } from '../../ports.ts';

export function createHealthRepository(prisma: PrismaClient): HealthRepository {
  return {
    async ping() {
      await prisma.$queryRaw`SELECT 1`;
    },
  };
}
