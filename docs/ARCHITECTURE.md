# Arquitetura da ZinidTech Academy

## 1. Visão geral

Duas partes, com um banco:

```
   cursos.zinidtech.com.br
        (academy-web)
              |  HTTPS / JSON
              v
   cursos.zinidtech.com.br/api  (backend)
              |
     PostgreSQL (Prisma)
              |
   gateway de pagamento (PIX) · SMTP · (futuro: vídeo e arquivos)
```

- **academy-web**: aplicação estática com o site público da Academy (catálogo, validação de certificado), a área do aluno (cursos, avaliações, certificados, pedidos, suporte) e o painel administrativo em `/admin`.
- **backend**: API REST versionada (`/api/v1`), única fonte de verdade das regras de negócio da Academy.

Este repositório **não** contém o site institucional da ZinidTech nem a API institucional; ver [`SEPARACAO.md`](SEPARACAO.md). Os dois sistemas não compartilham banco, segredos nem login (tokens de emissor/audiência diferentes).

Certificados: o PDF e o QR Code são gerados no próprio backend, sem dependências (`modules/certificates`); a emissão é uma função SQL atômica.

Regra central: toda decisão sensível (liberação de acesso, correção de provas, emissão de certificados, validação de webhooks) acontece **somente no backend**.

## 2. Marca

A Academy é a submarca educacional da ZinidTech: usa o símbolo e as cores da marca principal e o nome "Academy" com uma trilha de progresso. As diretrizes completas ficam no repositório `zinidtech`; aqui estão os arquivos prontos (`assets/branding/academy`) e os tokens de design (`packages/ui`, cópia).

## 3. Domínios (planejados, não assumidos como registrados)

| Domínio | Uso |
|---|---|
| cursos.zinidtech.com.br | Academy (inclui `/validar/CODIGO`) |
| cursos.zinidtech.com.br/api | API da Academy, no mesmo domínio (mesma origem). Não há `api.zinidtech.com.br`: cada produto da ZinidTech terá a sua própria API, e um subdomínio `api` pareceria uma API geral da empresa |

DNS, SSL e hospedagem em [`DEPLOYMENT.md`](DEPLOYMENT.md). As URLs vêm de variáveis de ambiente.

## 4. Tecnologias

- **Backend:** Node.js 22.18+ (executa TypeScript direto), Express 5, PostgreSQL 16, Prisma 6, Zod, JWT, Swagger/OpenAPI, Docker. Segurança: Argon2id, refresh tokens com rotação, RBAC, Helmet, CORS, limite de requisições.
- **Academy:** TypeScript sem dependências de execução, estática (decisão registrada em [`ACADEMY-WEB.md`](ACADEMY-WEB.md): sem React/Vite).
- **Monorepo:** npm workspaces (`apps/*`, `packages/*`).
- **Infra local:** Docker Compose (PostgreSQL, Mailpit).

## 5. Estrutura do repositório

```
zinidtech-academy/
├── apps/ (backend, academy-web)
├── packages/ui (tokens de design, cópia)
├── assets/branding/academy (logotipos prontos) e zinidtech/pattern-traces.svg
├── docs/
├── docker-compose.yml  .env.example  .gitignore  README.md  package.json
```

Pontos em aberto, a definir com o responsável (não assumidos): gateway de pagamento além do Inter PIX, provedor de vídeo e de arquivos, provedor de e-mail transacional e anti-spam, hospedagem, dados empresariais.

## 6. Backend

Estrutura de `apps/backend`:

```
prisma/            schema.prisma e migrations SQL (fonte de verdade do banco)
src/http/          núcleo independente do Express: despacho de rotas, CORS, limite de taxa,
                   envelope de resposta, erros, paginação
src/modules/       health, auth, users, catalog, learning, exams, orders, enrollments, certificates, admin, support: rotas, regras e serviços
src/security/      JWT, tokens opacos, CPF (validação, cifragem, índice cego), política de senha, RBAC
scripts/           create-admin (criação do primeiro administrador)
src/infra/         ligações com o mundo externo: Prisma (repositórios), Argon2 e SMTP (Nodemailer)
src/ports.ts       interfaces que a lógica usa (repositórios, e-mail, saúde)
src/openapi.ts     especificação gerada da tabela de rotas (src/routes.ts)
src/app.ts         adaptador Express (helmet, JSON, Swagger UI); só traduz entrada e saída
src/server.ts      composição: config, Prisma, rotas, desligamento limpo
```

Decisões:

- **A lógica não depende do Express nem do Prisma.** O núcleo recebe uma requisição neutra e devolve uma resposta; o Express é um adaptador fino. Isso permitiu testar quase tudo sem servidor e sem banco (portas com implementações falsas nos testes).
- **Uma tabela de rotas** (`src/routes.ts`) alimenta o servidor e o OpenAPI; documentação e código não divergem.
- **CORS, limite de requisições, erros e formato de resposta** são implementados no núcleo, não espalhados em middlewares.
- **Configuração por variáveis de ambiente validadas com Zod** na inicialização; o processo recusa subir com configuração inválida e nunca imprime valores (senhas) na mensagem de erro.
- Logs em JSON sem dados pessoais.
- **Avaliações :** a correção (nota, aprovação, prazo) é feita por funções SQL atômicas, e o gabarito nunca sai do servidor para o aluno; a regra dos 80% reaproveita `computeProgress`; o embaralhamento é derivado do id da tentativa. Ver [`EXAMS.md`](EXAMS.md).
- **Catálogo e progresso :** o preço cobrado vem de uma única função (`effectivePrice`) e o percentual de progresso de outra (`computeProgress`, aritmética inteira); posição de módulos/aulas, reordenação e gravação de progresso são funções SQL atômicas. Vídeo e arquivos têm só a referência/metadados: o provedor privado ainda não foi escolhido. Ver [`COURSES.md`](COURSES.md).
- **Autenticação :** o núcleo recebe um `Authenticator` (porta) e aplica Bearer + papel por rota; o token de acesso é validado **e** a sessão consultada no banco, e o papel vem do banco, não do token. As operações que precisam ser atômicas (rotação de refresh token com detecção de reuso, uso único de tokens de e-mail, bloqueio de conta) são funções PL/pgSQL, testadas num PostgreSQL real, chamadas pelo Prisma via `$queryRaw`. Ver [`AUTHENTICATION.md`](AUTHENTICATION.md).
- Node executa o TypeScript diretamente (Node 22.18+), sem etapa de compilação; a imagem Docker segue o mesmo caminho.
