# API ZinidTech (Fase 4).
# Contexto de build: a RAIZ do monorepositório.   docker build -f apps/backend/Dockerfile -t zinidtech-api .
# ATENÇÃO: este Dockerfile NÃO foi construído nem executado na Fase 4 (sem daemon Docker nem rede no ambiente
# de desenvolvimento). Teste `docker compose --profile api up --build` e relate qualquer erro.
# Recomendado: rodar `npm install` na raiz e versionar o package-lock.json (o build usa `npm ci` quando ele existe).
FROM node:22-bookworm-slim

# OpenSSL é exigido pelo motor do Prisma.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json* ./
COPY apps/backend/package.json apps/backend/package.json
# Instala as dependências do workspace do backend (inclui o CLI do Prisma, usado em `migrate deploy`).
RUN if [ -f package-lock.json ]; then npm ci --workspace @zinidtech/backend --include-workspace-root=false --include=dev; \
    else npm install --workspace @zinidtech/backend --include-workspace-root=false --include=dev; fi

COPY apps/backend/prisma apps/backend/prisma
COPY apps/backend/src apps/backend/src
COPY apps/backend/scripts apps/backend/scripts
RUN npx prisma generate --schema apps/backend/prisma/schema.prisma

# Processo sem privilégios de administrador.
USER node
EXPOSE 3000
ENV API_PORT=3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.API_PORT||3000)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "apps/backend/src/server.ts"]
