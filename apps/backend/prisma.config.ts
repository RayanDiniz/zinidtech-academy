import { defineConfig } from 'prisma/config';

// Prisma 7: a URL do banco e o caminho do esquema ficam aqui, não mais no schema.prisma nem no package.json.
// O CLI (migrate, validate) não carrega o .env sozinho: defina DATABASE_URL no ambiente (o compose de produção já faz).
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_URL ?? '' },
});
