# apps/backend

API REST **só da Academy** (`cursos.zinidtech.com.br/api`, no mesmo domínio da Academy; planejado). O site institucional da ZinidTech tem API e banco próprios, em outro repositório.

**Estado:** base da API, banco de dados, autenticação e usuários, cursos, módulos, aulas e progresso, **avaliações**. Implementados: configuração, formato de resposta e erros, CORS, limites de requisições, paginação, OpenAPI/Swagger, saúde, cadastro, confirmação de e-mail, login, refresh com rotação, logout, recuperação e troca de senha, perfil, histórico de sessões, RBAC, administração de usuários, vitrine de cursos, administração do catálogo e progresso do aluno com a regra dos 80%, avaliações com correção no servidor, pedidos, webhooks, reembolso total e matrículas (adaptador do Mercado Pago só PIX, **nunca executado contra o Mercado Pago**; o do Inter está sem uso; sem as variáveis `MERCADOPAGO_*`, pagar responde 503). certificados com PDF, QR Code, validação pública e revogação, painel administrativo (números, relatório, auditoria) e suporte ao aluno (pedidos com conversa). **Não existem ainda:** chatbot, e-mail ao aluno quando a equipe responde, boleto, cartão, envio de arquivos e vídeo.

**Stack:** Node.js 22.18+ (executa TypeScript direto), Express 5, Prisma 6, PostgreSQL 16, Zod, Argon2, Helmet, Nodemailer, Swagger UI.

## O que foi e o que não foi executado

| Parte | Situação |
|---|---|
| Banco (migrações SQL em PostgreSQL 16 real: 49 testes de integridade + 19 de autenticação, incluindo corridas entre conexões) | testado |
| Paridade `schema.prisma` x banco (leitor próprio) | testada |
| Núcleo da API: config, rotas, CORS, limites, erros, contato, OpenAPI | testado |
| Avaliações: correção no banco, tentativas e limite, prazo, trava do conteúdo, regra dos 80%, gabarito oculto (31 testes de rotas + 23 de banco, com concorrência) | testado (com repositório em memória e SQL em PostgreSQL real) |
| Catálogo e progresso: preço/promoção, regra dos 80%, acesso por matrícula, administração (37 testes de rotas + 17 de banco, com concorrência) | testado (com repositório em memória) |
| Autenticação e usuários: JWT, rotação de refresh, bloqueio, recuperação de senha, RBAC, CPF protegido (20 testes de primitivas + 39 de fluxos) | testado (com repositório em memória e hasher falso) |
| Regras do contato idênticas às do navegador | testado (comparação direta com `validation.js`) |
| Checagem de tipos | passou com as dependências reais instaladas (2026-12-11) |
| Camada Express (`src/app.ts`) e seus testes (`test/express/`) | testada (2026-12-11, dependências reais) |
| Prisma 7 / repositórios (`src/infra/prisma`) | executados em 2026-12-11 contra PostgreSQL 16 local: fluxo completo de 41 verificações pela API real (catálogo, prova, pedido, matrícula, progresso, certificado, suporte, painel). Sem teste automatizado versionado desse fluxo |
| Argon2id real e script `create-admin` | executados (2026-12-11): administrador criado com senha Argon2id e login pela API |
| `prisma validate` / `generate` / `migrate deploy` | executados (Prisma 7.10.1, 8 migrações) |
| Envio de e-mail (SMTP) | testado só contra um servidor SMTP falso; **nunca com um provedor real** |
| `Dockerfile` e perfil `api` do compose | **não construídos**; o `docker-compose.yml` foi só validado sintaticamente |

## Comandos

```bash
npm install                                   # na raiz do monorepositório
npm run prisma:validate -w @zinidtech/backend
npm run prisma:generate -w @zinidtech/backend
npm run db:migrate:deploy -w @zinidtech/backend
npm run backend:dev                           # http://localhost:3000, Swagger em /api/docs
npm run backend:test
npm run backend:typecheck
ADMIN_NAME=... ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run create-admin -w @zinidtech/backend   # primeiro SUPER_ADMIN
```

Testes de banco precisam de `psql` e de um PostgreSQL acessível por `PGHOST`/`PGPORT`/`PGUSER` (ver `docs/INSTALLATION.md`); sem isso são pulados e o relatório diz que foram pulados.

## Variáveis de ambiente

O servidor (`dev`/`start`) lê o `.env` da raiz do monorepositório. O **CLI do Prisma não**: exporte `DATABASE_URL` no terminal (ou use `apps/backend/.env`) antes de `prisma:validate`, `prisma:generate` e `db:migrate:deploy`.


Ver `.env.example` (seção Backend e E-mail). Obrigatórias: `DATABASE_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `CPF_ENCRYPTION_KEY` e `CPF_HASH_KEY` (ver [`docs/AUTHENTICATION.md`](../../docs/AUTHENTICATION.md)). Com `SMTP_HOST` definido, `CONTACT_TO` também é obrigatório. A API se recusa a iniciar com configuração inválida.

## Estrutura

Ver a seção "Backend" em [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md). Endpoints em [`docs/API.md`](../../docs/API.md); banco em [`docs/DATABASE.md`](../../docs/DATABASE.md).

## Como acrescentar uma rota

1. Crie o módulo em `src/modules/<dominio>/` com a lógica dependendo de portas (`src/ports.ts`), não do Prisma.
2. Declare a rota (método, caminho, CORS, `doc`) e inclua-a em `src/routes.ts`: a documentação OpenAPI sai da mesma tabela.
3. Escreva os testes com os repositórios falsos de `test/helpers/fakes.ts`. O teste de OpenAPI falha se a rota ficar sem documentação.
