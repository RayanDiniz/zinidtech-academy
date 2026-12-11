# Instalação (ambiente de desenvolvimento)

Este repositório é só da **ZinidTech Academy**: a aplicação do aluno e o painel administrativo (`apps/academy-web`) e a API com o banco da Academy (`apps/backend`). O site institucional da ZinidTech fica no repositório `zinidtech`, com API e banco próprios. O que foi feito em cada etapa está em [`ETAPAS.md`](ETAPAS.md).

## Requisitos

- Node.js 22.18 ou superior e npm 10 ou superior (a API e a Academy executam TypeScript diretamente)
- Docker e Docker Compose
- Git

## Passos

1. Clone o repositório `zinidtech-academy`.
2. Copie as variáveis de ambiente e ajuste ao menos `POSTGRES_PASSWORD` e `DATABASE_URL`:
   ```bash
   cp .env.example .env
   ```
3. Suba a infraestrutura:
   ```bash
   docker compose up -d
   ```
   - PostgreSQL em `127.0.0.1:5432`
   - Mailpit (SMTP em `127.0.0.1:1025`, interface em http://127.0.0.1:8025)
4. Verifique:
   ```bash
   docker compose ps
   ```

## Academy (aplicação do aluno e painel)

```bash
cd apps/academy-web
npm install        # ferramentas de desenvolvimento
npm run build      # gera dist/ (usa ACADEMY_URL, API_URL e CORPORATE_URL do ambiente)
npm run serve      # http://127.0.0.1:5174 (padrão do serve)
npm test
```

Variáveis e detalhes em [`apps/academy-web/README.md`](../apps/academy-web/README.md) e [`ACADEMY-WEB.md`](ACADEMY-WEB.md). O endereço do site institucional (`CORPORATE_URL`) só é usado no link "ZinidTech" do menu e do rodapé.

## API e banco de dados

Requer a infraestrutura acima rodando (PostgreSQL).

**Antes de subir a API**, gere os segredos de autenticação e coloque no `.env` (a API recusa subir sem eles; ver `.env.example`):

```bash
node -e "console.log('JWT_ACCESS_SECRET='+require('crypto').randomBytes(48).toString('base64url'))"
node -e "console.log('JWT_REFRESH_SECRET='+require('crypto').randomBytes(48).toString('base64url'))"
node -e "console.log('CPF_ENCRYPTION_KEY='+require('crypto').randomBytes(32).toString('base64'))"
node -e "console.log('CPF_HASH_KEY='+require('crypto').randomBytes(32).toString('base64'))"
```

Guarde cópia segura da `CPF_ENCRYPTION_KEY` (sem ela os CPFs gravados não podem ser lidos). Depois de migrar, crie o primeiro administrador: `ADMIN_NAME="..." ADMIN_EMAIL=... ADMIN_PASSWORD='...' npm run create-admin -w @zinidtech/backend`.

```bash
# na raiz do repositório
npm install                                   # instala as dependências do backend (primeira vez)
npm run prisma:generate -w @zinidtech/backend # gera o Prisma Client
npm run db:migrate:deploy -w @zinidtech/backend  # aplica as migrações SQL no banco do DATABASE_URL
npm run backend:dev                           # API em http://localhost:3000  (Swagger em /api/docs)
npm run backend:test                          # testes
npm run backend:typecheck
```

**Prisma 7:** o caminho do esquema e a URL do banco ficam em `apps/backend/prisma.config.ts` (a URL vem de `DATABASE_URL`); a API conecta pelo adaptador `@prisma/adapter-pg`. Fora de `apps/backend`, use `--config apps/backend/prisma.config.ts` (é o que os compose fazem).

**Importante:** o CLI do Prisma (`prisma:validate`, `prisma:generate`, `db:migrate:deploy`) **não lê o `.env` da raiz**. Exporte `DATABASE_URL` no terminal (ou copie o `.env` para `apps/backend/.env`, que também é ignorado pelo Git). O `backend:dev` lê o `.env` da raiz normalmente.

Pelo Docker (perfil `api`, migra e sobe a API): `npm run docker:api`.

Testes de banco: exigem um PostgreSQL acessível pelas variáveis padrão `PGHOST`, `PGPORT`, `PGUSER` (e `PGPASSWORD`), com permissão de criar bancos temporários, e o cliente `psql` no PATH. Por exemplo, com o PostgreSQL do `docker compose up`: `PGHOST=127.0.0.1 PGPORT=5432 PGUSER=zinidtech_academy PGPASSWORD=<sua senha> npm run backend:test`. Sem isso, os testes de banco são **pulados** (e aparecem como pulados no relatório).

**Primeira execução:** a API foi escrita sem acesso à rede, então `npm install` (inclusive o pacote nativo `argon2`), `prisma generate`, `prisma validate`, os testes da camada Express e o `docker build` **nunca rodaram**. Rode nesta ordem e relate o primeiro erro que aparecer: `npm install`, `npm run prisma:validate -w @zinidtech/backend`, `npm run prisma:generate -w @zinidtech/backend`, `npm run backend:typecheck`, `npm run backend:test`. Versione o `package-lock.json` gerado.

Detalhes em [`apps/backend/README.md`](../apps/backend/README.md).

## Segurança

Não versione o `.env`. Use senhas diferentes em cada ambiente.
