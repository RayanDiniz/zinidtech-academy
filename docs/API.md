# API da ZinidTech Academy

Esta é a API **só da Academy** (plataforma de cursos). Ela tem banco próprio e não atende o site institucional da ZinidTech, que passou a ter API e banco próprios no repositório `zinidtech` (ver [`SEPARACAO.md`](SEPARACAO.md)).

**Estado:** implementada em `apps/backend`, por etapas (ver [`ETAPAS.md`](ETAPAS.md)): base da API, autenticação e usuários, cursos e progresso, avaliações, pedidos/pagamentos/matrículas (adaptador Mercado Pago só PIX, ainda não validado no Mercado Pago), certificados, painel administrativo e suporte ao aluno. O núcleo, a camada Express, o acesso ao banco via Prisma 7 e o Argon2 foram executados e testados em 2026-12-11 contra PostgreSQL local (ver [`REVISAO.md`](REVISAO.md) e [Limitações](#limitações)); o Mercado Pago real, o e-mail real e o Docker não. Detalhes: segurança em [`AUTHENTICATION.md`](AUTHENTICATION.md); catálogo e progresso em [`COURSES.md`](COURSES.md); avaliações em [`EXAMS.md`](EXAMS.md); pedidos e pagamentos em [`PAYMENTS.md`](PAYMENTS.md); certificados em [`CERTIFICATES.md`](CERTIFICATES.md); painel em [`ADMIN.md`](ADMIN.md); suporte em [`SUPPORT.md`](SUPPORT.md).

## Princípios

- REST, JSON, versionada por prefixo: `/api/v1`.
- Backend independente do frontend, consumido por `academy-web`.
- Validação de entrada com Zod em todas as rotas; autenticação JWT; autorização por RBAC.
- Documentação OpenAPI/Swagger gerada junto com o código; endpoint não documentado não é considerado pronto.
- Paginação, filtros e ordenação padronizados em listagens.
- Tratamento global de erros com o mesmo formato de resposta.

## Organização das rotas

As rotas de administração ficam sob `/api/v1/admin/...`, as do aluno sob `/api/v1/me/...` e as de suporte do aluno sob `/api/v1/support/...`. Rota que não existe responde 404. As rotas implementadas estão nas tabelas abaixo.

## Formato de resposta

```json
{
  "success": true,
  "message": "Operação realizada com sucesso",
  "data": {},
  "meta": {}
}
```

Em erro: `success: false`, `message` legível, `data: null`, `meta.code` (código estável, ex.: `VALIDATION_ERROR`), `meta.requestId` e, quando aplicável, `meta.errors` com as mensagens por campo. Em listagens, `meta` traz `page`, `pageSize`, `total` e `totalPages`. Toda resposta carrega o cabeçalho `X-Request-Id`.

Códigos: `BAD_REQUEST` (400), `UNAUTHORIZED` e `INVALID_CREDENTIALS` (401), `CONFLICT` (409), `FORBIDDEN` e `EMAIL_NOT_VERIFIED` (403), `INVALID_TOKEN` (400, link de e-mail inválido ou expirado), `NOT_FOUND` (404), `METHOD_NOT_ALLOWED` (405), `UNSUPPORTED_MEDIA_TYPE` (415), `PAYLOAD_TOO_LARGE` (413), `VALIDATION_ERROR` (422), `RATE_LIMITED` e `TOO_FAST` (429), `INTERNAL_ERROR` (500), `SERVICE_UNAVAILABLE` (503). Erros 500 nunca expõem a causa.

## Endpoints de base

| Método e caminho | Função | CORS |
|---|---|---|
| `GET /api/v1/health` | Processo no ar (não consulta o banco) | — |
| `GET /api/v1/health/ready` | Consulta o PostgreSQL; 503 se indisponível | — |
| `GET /api/v1/openapi.json` | Especificação OpenAPI 3.0 (só com Swagger habilitado) | — |
| `GET /api/docs` | Swagger UI (só com Swagger habilitado; padrão: fora de produção) | — |

## Autenticação e usuários (Fase 5)

Rotas autenticadas usam `Authorization: Bearer <accessToken>`. Sem token ou com token inválido/expirado/de sessão encerrada: `401` com `WWW-Authenticate: Bearer`. Papel insuficiente: `403`. Todas as respostas destas rotas têm `Cache-Control: no-store`. CORS: origem da Academy e extras.

| Método e caminho | Quem | Função |
|---|---|---|
| `POST /api/v1/auth/register` | público | Cadastro (`name`, `email`, `cpf`, `password`, `consent: true`). Resposta idêntica exista ou não a conta (201). |
| `POST /api/v1/auth/verify-email` | público | Confirma o e-mail (`token`, uso único). |
| `POST /api/v1/auth/resend-verification` | público | Reenvia a confirmação (202 genérico; 1 por minuto). |
| `POST /api/v1/auth/login` | público | `email` + `password` → `accessToken`, `refreshToken`, `user`. |
| `POST /api/v1/auth/refresh` | público | `refreshToken` → novo par (rotação; reuso encerra a sessão). |
| `POST /api/v1/auth/logout` | autenticado | Encerra a sessão atual. |
| `POST /api/v1/auth/logout-all` | autenticado | Encerra todas as sessões. |
| `POST /api/v1/auth/forgot-password` | público | Pede o e-mail de redefinição (202 genérico). |
| `POST /api/v1/auth/reset-password` | público | `token` + `password`; encerra todas as sessões. |
| `POST /api/v1/auth/change-password` | autenticado | `currentPassword` + `newPassword`; encerra as outras sessões. |
| `GET /api/v1/users/me` | autenticado | Perfil (CPF mascarado). |
| `PATCH /api/v1/users/me` | autenticado | Altera `name` e/ou `phone`. |
| `GET /api/v1/users/me/sessions` | autenticado | Histórico das últimas 50 sessões (dispositivo, IP, datas, motivo do encerramento). |
| `DELETE /api/v1/users/me/sessions/:id` | autenticado | Encerra uma sessão própria. |
| `GET /api/v1/users` | ADMIN, SUPER_ADMIN | Lista paginada; filtros `q`, `role`, `status`; `sort` (`createdAt`, `name`, `email`; `-` para decrescente). |
| `GET /api/v1/users/:id` | ADMIN, SUPER_ADMIN | Detalhe (sem CPF). |
| `PATCH /api/v1/users/:id/status` | ADMIN, SUPER_ADMIN | `ACTIVE` ou `SUSPENDED` (ADMIN só em INSTRUCTOR/STUDENT). |
| `PATCH /api/v1/users/:id/role` | SUPER_ADMIN | Altera o papel (não o próprio). |

Limites por IP: `RATE_LIMIT_LOGIN_MAX` (login) e `RATE_LIMIT_AUTH_MAX` (demais rotas de autenticação), além do global. Esquema de segurança `bearerAuth` documentado no OpenAPI.

## Cursos, módulos, aulas e progresso (Fase 6)

Regras completas em [`COURSES.md`](COURSES.md). Rotas de administração exigem `ADMIN` ou `SUPER_ADMIN`; as de `/me` exigem login **e matrícula ativa** no curso.

| Método e caminho | Quem | Função |
|---|---|---|
| `GET /api/v1/categories` | público | Categorias ativas |
| `GET /api/v1/courses` | público | Vitrine paginada: `q`, `category`, `level`, `sort` (`title`, `price`, `publishedAt`; `-` desc.) |
| `GET /api/v1/courses/:slug` | público | Detalhe e programa (só títulos e metadados das aulas publicadas) |
| `GET /api/v1/me/courses` | aluno | Matrículas ativas com progresso |
| `GET /api/v1/me/courses/:slug` | aluno matriculado | Módulos e aulas, progresso, aula de retomada |
| `GET /api/v1/me/lessons/:id` | aluno matriculado | Aula, anexos (metadados) e navegação anterior/próxima |
| `PUT /api/v1/me/lessons/:id/progress` | aluno matriculado | Inicia/salva posição (`positionSeconds`) |
| `POST` / `DELETE /api/v1/me/lessons/:id/complete` | aluno matriculado | Conclui / reabre; devolve progresso e `eligibleForExam` (≥ 80% das obrigatórias) |
| `GET`, `POST /api/v1/admin/categories`; `PATCH .../:id` | admin | Categorias (inclui ativar/desativar) |
| `GET`, `POST /api/v1/admin/instructors`; `PATCH .../:id` | admin | Instrutores |
| `GET`, `POST /api/v1/admin/courses`; `GET`, `PATCH .../:id` | admin | Lista (qualquer situação), cria, detalha (com módulos e aulas), altera |
| `POST /api/v1/admin/courses/:id/publish`, `/archive`, `/unarchive` | admin | Situação do curso |
| `POST /api/v1/admin/courses/:id/modules`; `PUT .../modules/order` | admin | Cria módulo; reordena |
| `PATCH`, `DELETE /api/v1/admin/modules/:id` | admin | Altera; apaga (recusado com progresso) |
| `POST /api/v1/admin/modules/:id/lessons`; `PUT .../lessons/order` | admin | Cria aula; reordena |
| `GET`, `PATCH`, `DELETE /api/v1/admin/lessons/:id` | admin | Aula completa; altera/publica; apaga (recusado com progresso) |
| `POST /api/v1/admin/lessons/:id/attachments`; `DELETE /api/v1/admin/attachments/:id` | admin | Registra/remove **metadados** de anexo (sem envio de arquivo) |

## Avaliações (Fase 7)

Regras completas em [`EXAMS.md`](EXAMS.md). Rotas de administração exigem `ADMIN` ou `SUPER_ADMIN`; as de `/me` exigem login e matrícula ativa no curso. A correção acontece **exclusivamente no servidor** e o gabarito nunca é enviado ao aluno.

| Método e caminho | Quem | Função |
|---|---|---|
| `GET`, `POST /api/v1/admin/courses/:id/exam` | admin | Vê (com gabarito) / cria a avaliação do curso (uma por curso; nasce em rascunho) |
| `PATCH /api/v1/admin/exams/:id` | admin | Altera; nota mínima e tempo limite travam depois da 1ª tentativa |
| `POST /api/v1/admin/exams/:id/publish`, `/unpublish` | admin | Publica (exige questões válidas) / volta a rascunho |
| `POST /api/v1/admin/exams/:id/questions` | admin | Adiciona questão (2 a 6 alternativas, exatamente 1 correta) |
| `PUT`, `DELETE /api/v1/admin/questions/:id` | admin | Substitui / apaga questão; recusado (409) depois da 1ª tentativa |
| `GET /api/v1/me/courses/:slug/exam` | aluno matriculado | Regras, elegibilidade (≥ 80%), tentativas usadas/restantes, melhor nota, histórico |
| `POST /api/v1/me/courses/:slug/exam/attempts` | aluno matriculado | Inicia (201) ou retoma (200) a tentativa; questões embaralhadas, sem gabarito |
| `GET /api/v1/me/exam-attempts/:id` | dono | Em andamento: questões, respostas salvas e tempo restante; encerrada: nota, aprovação e acertos |
| `PUT /api/v1/me/exam-attempts/:id/answers/:questionId` | dono | Salva/troca a resposta (`optionId`); não corrige |
| `POST /api/v1/me/exam-attempts/:id/submit` | dono | Envia e recebe a nota; idempotente |

### Pedidos, pagamentos e matrículas (Fase 8)

Sem gateway configurado, gerar pagamento responde 503 e o webhook 404. Com o Mercado Pago configurado (`MERCADOPAGO_*`), só `PIX` é atendido (`BOLETO` e `CREDIT_CARD` respondem 503); o webhook é `POST /api/v1/webhooks/payments/mercado_pago`, autenticado pela assinatura `x-signature` (API Orders do Mercado Pago). O adaptador do Inter existe, mas está sem uso. Veja [`PAYMENTS.md`](PAYMENTS.md).

| Rota | Quem | O que faz |
|---|---|---|
| `POST /api/v1/me/orders` | aluno (e-mail confirmado) | Cria pedido (`courseIds`, 1 a 10); preço calculado no servidor; gratuito já nasce pago e matriculado |
| `GET /api/v1/me/orders`, `/me/orders/:id` | dono | Lista / detalha, com instruções do pagamento pendente |
| `POST /api/v1/me/orders/:id/payments` | dono | Gera a cobrança (`method`: PIX, BOLETO, CREDIT_CARD); 201 novo, 200 existente; 503 sem gateway |
| `POST /api/v1/me/orders/:id/cancel` | dono | Cancela pedido pendente |
| `POST /api/v1/webhooks/payments/:provider` | gateway | Autenticidade pelo adaptador; confirma por consulta ao gateway; idempotente |
| `GET /api/v1/admin/orders`, `/admin/orders/:id` | admin | Lista (filtros `status`, `userId`) / detalha, com ids do gateway |
| `POST /api/v1/admin/orders/:id/cancel`, `/refund` | admin | Cancela pendente / reembolso **total** (gateway primeiro), auditados |
| `GET/POST /api/v1/admin/enrollments`, `GET/PATCH /admin/enrollments/:id` | admin | Lista (filtros `userId`, `courseId`, `status`, `source`) / libera sem pagamento (vitalícia ou temporária) / suspende, reativa, cancela, auditados |

A especificação é **gerada da mesma tabela de rotas** que o servidor usa; um teste falha se houver rota sem documentação ou documentação de rota inexistente.

### Certificados (Fase 9)

Detalhes, regras e decisões em [`CERTIFICATES.md`](CERTIFICATES.md). Respostas de PDF usam `application/pdf` (fora do envelope).

| Rota | Quem | O que faz |
|---|---|---|
| `POST /api/v1/me/certificates` | aluno | Emite (`courseId`); 201 novo, 200 existente, 409 com `meta.errors.requirement` (`payment`, `progress`, `exam`) |
| `GET /api/v1/me/certificates`, `/me/certificates/:id` | dono | Lista / detalha |
| `GET /api/v1/me/certificates/:id/pdf` | dono | PDF com QR Code; revogado dá 409 |
| `GET /api/v1/certificates/verify/:code` | público | Autêntico (`VALID`/`REVOKED`) ou 404; sem CPF nem e-mail |
| `GET /api/v1/admin/certificates`, `/:id`, `/:id/pdf` | admin | Lista (filtros) / detalha / PDF |
| `POST /api/v1/admin/certificates/:id/revoke` | admin | Revoga com motivo, auditado |

### Mudanças feitas na Fase 10 (para o frontend)

- `GET /courses` e `GET /courses/:slug` trazem o `id` (UUID) do curso, exigido por `POST /me/orders`. Módulos e aulas continuam sem id público.
- `GET /me/courses` e `GET /me/courses/:slug` trazem `courseId`, exigido por `POST /me/certificates`.
- CORS: `Access-Control-Expose-Headers: Content-Disposition, X-Request-Id, Retry-After` (só para origens liberadas).

### Painel administrativo

Detalhes e definições dos números em [`ADMIN.md`](ADMIN.md). Todas as rotas exigem `ADMIN` ou `SUPER_ADMIN`.

| Rota | O que faz |
|---|---|
| `GET /api/v1/admin/dashboard` | Alunos, cursos, matrículas, faturamento, vendas, pendentes, certificados, pedidos de suporte em aberto, mais vendidos |
| `GET /api/v1/admin/reports/sales` | `from`, `to` (inclusivo), `groupBy=day\|month`; padrão últimos 30 dias |
| `GET /api/v1/admin/audit-logs` | Filtros `action`, `entityType`, `entityId`, `actorUserId`; somente leitura |

### Suporte ao aluno

Regras e decisões em [`SUPPORT.md`](SUPPORT.md). O aluno só enxerga os próprios pedidos; pedido de outro aluno responde 404.

| Rota | Quem | O que faz |
|---|---|---|
| `POST /api/v1/support/tickets` | aluno logado | Abre pedido (`category`, `subject`, `message`); até 5 em aberto por aluno (409 acima disso); limite de tentativas por IP (429) |
| `GET /api/v1/support/tickets` | aluno | Meus pedidos, mais recentes primeiro |
| `GET /api/v1/support/tickets/:id` | dono | Pedido com a conversa |
| `POST /api/v1/support/tickets/:id/messages` | dono | Responde; volta a `OPEN`; pedido encerrado responde 409 |
| `GET /api/v1/admin/support/tickets` | admin | Lista com nome e e-mail do aluno; filtros `status` e `category` |
| `GET /api/v1/admin/support/tickets/:id` | admin | Pedido com a conversa |
| `POST /api/v1/admin/support/tickets/:id/messages` | admin | Responde; passa a `ANSWERED`; encerrado responde 409 |
| `PATCH /api/v1/admin/support/tickets/:id` | admin | `status`: `CLOSED` (encerra) ou `OPEN` (reabre) |

## Segurança da API

- Rate limiting por IP: global e mais restrito no suporte, no login e nas demais rotas de autenticação. **Em memória**: cada instância da API conta separado; com várias instâncias é preciso um armazenamento compartilhado (Redis). Atrás de proxy, configure `TRUST_PROXY`, senão o IP visto é o do proxy.
- Helmet e CORS restrito às origens configuradas (nunca `*`, nunca credenciais).
- Corpo JSON limitado (`BODY_LIMIT_KB`); logs em JSON sem dados pessoais (chaves como e-mail, telefone, mensagem, IP e tokens são removidas).
- Webhooks de pagamento validados e idempotentes; nunca confiar em confirmação vinda do frontend.
- Ações administrativas gravam registro de auditoria.

## Limitações

- A camada Express (`src/app.ts`), o Prisma Client, o SMTP (Nodemailer), o Helmet e o Swagger UI **não foram executados** no ambiente de desenvolvimento: ele não tinha esses pacotes. Os testes de `apps/backend/test/express/` estão escritos para rodar depois do `npm install` e são pulados enquanto os pacotes faltarem.
- Toda a lógica (configuração, roteamento, CORS, limites, erros, formato, validação, OpenAPI) fica num núcleo independente do Express e **é testada**. As funções SQL são testadas em PostgreSQL real.
- Limite de requisições em memória (por instância).
- Os repositórios Prisma (autenticação, catálogo, avaliações, pedidos, certificados, painel e suporte) **não foram executados**; veja o "o que não foi verificado" de cada documento.
- O Argon2 (pacote `argon2`) **não foi executado**.
- O adaptador do Mercado Pago (PIX) **nunca foi executado contra o Mercado Pago** (e o do Inter, sem uso, nunca contra o Inter); veja [`PAYMENTS.md`](PAYMENTS.md#o-que-não-foi-verificado).
- Vídeo privado e armazenamento de arquivos **não estão integrados**: não há reprodução nem download.
- Suporte: o aluno não recebe e-mail quando a equipe responde; não há chatbot (ver [`SUPPORT.md`](SUPPORT.md)).
