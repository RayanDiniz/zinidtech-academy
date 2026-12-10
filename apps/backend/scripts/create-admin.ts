/**
 * Cria o primeiro SUPER_ADMIN (ou outro usuário com papel administrativo) fora da API pública.
 *
 *   ADMIN_NAME="Nome Sobrenome" ADMIN_EMAIL=voce@exemplo.com.br ADMIN_PASSWORD='...' \
 *     npm run create-admin -w @zinidtech/backend
 *
 * Opcional: ADMIN_ROLE (SUPER_ADMIN | ADMIN | INSTRUCTOR; padrão SUPER_ADMIN).
 * A senha vem do ambiente (não de argumento de linha de comando) para não ficar no histórico do shell.
 * Ainda não foi executado contra um PostgreSQL via Prisma neste ambiente de desenvolvimento.
 */
import { ConfigError, loadConfig } from '../src/config.ts';
import { createArgon2Hasher } from '../src/infra/argon2-hasher.ts';
import { createAuditLog, createAuthRepository } from '../src/infra/prisma/auth-repositories.ts';
import { createPrisma } from '../src/infra/prisma/client.ts';
import { createLogger } from '../src/logger.ts';
import { createPrivilegedUser } from '../src/modules/auth/service.ts';
import { AppError } from '../src/http/errors.ts';
import { isRole } from '../src/security/rbac.ts';

async function main(): Promise<number> {
  const { ADMIN_NAME: name, ADMIN_EMAIL: email, ADMIN_PASSWORD: password, ADMIN_ROLE: roleRaw = 'SUPER_ADMIN' } = process.env;
  if (!name || !email || !password) {
    process.stderr.write('Informe ADMIN_NAME, ADMIN_EMAIL e ADMIN_PASSWORD no ambiente.\n');
    return 2;
  }
  if (!isRole(roleRaw)) {
    process.stderr.write('ADMIN_ROLE deve ser SUPER_ADMIN, ADMIN ou INSTRUCTOR.\n');
    return 2;
  }
  let config;
  try {
    config = loadConfig(process.env);
  } catch (err) {
    process.stderr.write(`${err instanceof ConfigError ? err.message : 'Configuração inválida'}\n`);
    return 1;
  }
  const prisma = createPrisma(config.databaseUrl);
  try {
    const id = await createPrivilegedUser(
      { auth: createAuthRepository(prisma), hasher: createArgon2Hasher(), audit: createAuditLog(prisma), now: () => new Date(), log: createLogger(config.logLevel) },
      { name, email, password, role: roleRaw },
    );
    process.stdout.write(`Usuário ${roleRaw} criado (id ${id}).\n`);
    return 0;
  } catch (err) {
    if (err instanceof AppError && err.details) {
      for (const [field, msg] of Object.entries(err.details)) process.stderr.write(`${field}: ${msg}\n`);
      return 1;
    }
    process.stderr.write(`Falha ao criar o usuário: ${err instanceof Error ? err.name : 'erro desconhecido'}\n`);
    return 1;
  } finally {
    await prisma.$disconnect();
  }
}

process.exit(await main());
