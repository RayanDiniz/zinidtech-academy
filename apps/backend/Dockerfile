# API da ZinidTech Academy.
# Contexto de build: a RAIZ do repositório.   docker build -f apps/backend/Dockerfile -t zinidtech-academy-api .
# ATENÇÃO: este Dockerfile NUNCA foi construído nem executado (sem daemon Docker nem rede no ambiente de desenvolvimento).
# Teste `docker compose --profile api up --build` (desenvolvimento) e o compose de produção e relate qualquer erro.
# Reprodutibilidade: o package-lock.json ainda NÃO existe no repositório (gerá-lo exige rede). Gere com `npm install` na raiz e
# versione-o. Em produção o build exige o arquivo (REQUIRE_LOCKFILE=1 no compose de produção): sem ele o build falha.
FROM node:22-bookworm-slim

# OpenSSL é exigido pelo motor do Prisma.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production

ARG REQUIRE_LOCKFILE=0
COPY package.json package-lock.json* ./
COPY apps/backend/package.json apps/backend/package.json
# O npm precisa ver todos os pacotes do workspace para resolver o package-lock.
COPY apps/academy-web/package.json apps/academy-web/package.json
RUN if [ "$REQUIRE_LOCKFILE" = "1" ] && [ ! -f package-lock.json ]; then echo "ERRO: package-lock.json ausente; versione-o antes de construir para produção" >&2; exit 1; fi
# Instala as dependências do workspace do backend (inclui o CLI do Prisma, usado em `migrate deploy`).
RUN if [ -f package-lock.json ]; then npm ci --workspace @zinidtech/backend --include-workspace-root=false --include=dev; \
    else npm install --workspace @zinidtech/backend --include-workspace-root=false --include=dev; fi

COPY apps/backend/prisma apps/backend/prisma
COPY apps/backend/prisma.config.ts apps/backend/prisma.config.ts
COPY apps/backend/src apps/backend/src
COPY apps/backend/scripts apps/backend/scripts
# Prisma 7: o caminho do esquema e a URL do banco vêm do prisma.config.ts (a URL, da variável DATABASE_URL, só necessária em migrate).
RUN npx prisma generate --config apps/backend/prisma.config.ts

# Processo sem privilégios de administrador.
USER node
EXPOSE 3000
ENV API_PORT=3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.API_PORT||3000)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "apps/backend/src/server.ts"]
