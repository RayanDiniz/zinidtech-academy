# Banco de dados da ZinidTech Academy

PostgreSQL 16 com Prisma. Este é o banco **só da Academy**; o site institucional da ZinidTech tem outro banco, no repositório `zinidtech` (ver [`SEPARACAO.md`](SEPARACAO.md)).

**Estado:** oito migrações, criadas por etapa (ver [`ETAPAS.md`](ETAPAS.md)): inicial, autenticação (`20260102000000_auth`), catálogo (`20260103000000_catalog`), avaliações (`20260104000000_exams`), pedidos (`20260105000000_orders`), certificados (`20260106000000_certificates`), painel (`20260107000000_admin_reports`) e suporte ao aluno (`20260108000000_support`), com o `schema.prisma`. As seções "Separação lógica" a "Dados pessoais" são o plano original; onde a implementação difere, a seção da etapa vale.

**Sobre a separação:** as migrações `20260101000000_init` e `20260107000000_admin_reports` foram **reescritas** ao criar este repositório, para tirar as tabelas do institucional (`company_services`, `company_settings`, `contact_messages`) e o enum `contact_status`. Isso é seguro porque nenhum banco real foi criado com as migrações antigas (o projeto nunca foi implantado). Se algum banco de teste seu foi criado com as migrações antigas, **crie um banco novo**: a mudança não é uma migração incremental. Daqui em diante, não reescreva migrações já aplicadas; crie pastas novas.

## Separação lógica

| Grupo | Entidades |
|---|---|
| Identidade e acesso | `users`, `user_sessions`, `auth_tokens`, `roles`, `permissions`, `role_permissions` |
| Educacional | `instructors`, `categories`, `courses`, `course_modules`, `lessons`, `lesson_attachments`, `enrollments`, `lesson_progress`, `exams`, `exam_questions`, `exam_options`, `exam_attempts`, `exam_answers`, `certificates`, `certificate_events` |
| Comercial | `orders`, `order_items`, `payments`, `payment_webhook_events` |
| Atendimento | `support_tickets`, `support_messages` |
| Transversal | `audit_logs` |

## Relacionamentos principais

- `users` 1—N `user_sessions` (refresh tokens guardados como hash, com rotação).
- `roles` N—N `permissions`; `users` possuem um papel: SUPER_ADMIN, ADMIN, INSTRUCTOR ou STUDENT.
- `instructors` pode se vincular a `users`; `courses` pertencem a uma `categories` e a um instrutor.
- `courses` 1—N `course_modules` 1—N `lessons` 1—N `lesson_attachments`.
- `enrollments` liga `users` a `courses` (uma matrícula ativa por usuário e curso), com modalidade vitalícia ou temporária, data de início e de expiração, e origem (pagamento ou liberação administrativa).
- `lesson_progress` liga `enrollments` a `lessons` (iniciada, concluída). O percentual é calculado no backend.
- `exams` 1—N `exam_questions` 1—N `exam_options`; `exam_attempts` 1—N `exam_answers`.
- `orders` 1—N `order_items`; `payments` pertence a um pedido; `payment_webhook_events` registra cada evento recebido.
- `certificates` referencia a matrícula e a tentativa aprovada; `certificate_events` registra emissão, revogação e consultas relevantes.
- `audit_logs` registra quem fez o quê (liberações administrativas, revogações, alterações de configuração).

## Constraints e índices previstos

- Únicos: `users.email`, `users.cpf` (armazenado de forma protegida), `certificates.code`, `categories.slug`, `courses.slug`.
- Única matrícula ativa por (`user_id`, `course_id`).
- Idempotência de webhooks: único (`provider`, `provider_event_id`) em `payment_webhook_events`.
- Único por (`enrollment_id`, `lesson_id`) em `lesson_progress`.
- Índices em chaves estrangeiras e em campos de consulta frequente (status de pagamento, data de expiração da matrícula, código de certificado).
- Valores monetários em centavos (inteiro), nunca em ponto flutuante.
- Notas de 0 a 10 com restrição de faixa; limite de tentativas configurável por avaliação.

## Dados pessoais (LGPD)

- CPF: validado no cadastro, nunca exposto em respostas públicas nem na validação de certificados; armazenamento com proteção adicional (definida na Fase 5).
- E-mail e CPF nunca aparecem em `certificates` públicos.
- Política de retenção e exclusão será documentada na Fase 12.

## Implementação (Fase 4)

**Onde:** `apps/backend/prisma/schema.prisma` e `apps/backend/prisma/migrations/20260101000000_init/migration.sql`.

**Fonte de verdade:** a migração SQL, escrita à mão. O `schema.prisma` descreve tabelas, colunas e relações para o Prisma Client. O que o Prisma não expressa (CHECK, índices parciais, FKs compostas, gatilhos, restrições adiáveis) existe só no SQL.

### Tabelas

A migração inicial criou as tabelas educacionais e comerciais (mais `role_permissions`, a relação N—N entre papéis e permissões). A de autenticação acrescentou `auth_tokens` e a de suporte, `support_tickets` e `support_messages`: **28 tabelas** no total (um teste confere a lista). Nomes de tabelas e colunas em `snake_case`; chaves primárias UUID (`gen_random_uuid()`); datas em `timestamptz`; dinheiro em `integer` (centavos).

### O que o banco garante por conta própria

| Regra | Como |
|---|---|
| E-mail único e sempre em minúsculas | `UNIQUE` + `CHECK (email = lower(email))` |
| CPF único (vários usuários podem ficar sem CPF) | `UNIQUE` sobre coluna que aceita `NULL` |
| Uma matrícula **em aberto** (ATIVA ou SUSPENSA) por usuário e curso | índice único parcial; matrículas EXPIRADA/CANCELADA não bloqueiam nova matrícula |
| Origem da matrícula coerente | PAGAMENTO exige item de pedido; ADMIN exige quem liberou |
| Acesso temporário tem validade posterior ao início; vitalício não expira | `CHECK` em `courses` e `enrollments` |
| Webhook idempotente | `UNIQUE (provider, provider_event_id)`; o backend usa `ON CONFLICT DO NOTHING` para detectar repetição |
| Pagamento não duplica no provedor | `UNIQUE (provider, provider_payment_id)`; confirmado exige `paid_at` |
| Um progresso por matrícula e aula | `UNIQUE (enrollment_id, lesson_id)` |
| Notas de 0 a 10 | `CHECK` em `exams.passing_grade` e `exam_attempts.grade` (`numeric(4,2)`) |
| Uma tentativa em andamento por matrícula e prova; número de tentativa único | índice único parcial + `UNIQUE` |
| Tentativa enviada tem data, nota e resultado | `CHECK` |
| Uma alternativa correta por questão | índice único parcial |
| A alternativa respondida pertence à questão | FK composta `(option_id, question_id)` |
| Certificado: código único e com formato restrito; um por matrícula | `UNIQUE` + `CHECK` |
| Certificado coerente com matrícula, tentativa, curso e usuário | FKs compostas |
| Revogação coerente (`status` e `revoked_at` andam juntos) | `CHECK` |
| Trilha de auditoria imutável | gatilhos recusam `UPDATE` e `DELETE` em `audit_logs` |
| `updated_at` sempre atualizado | gatilho `set_updated_at` |
| Reordenação de módulos, aulas, questões e alternativas numa transação | `UNIQUE ... DEFERRABLE INITIALLY DEFERRED` |
| Não apagar o que tem histórico | `ON DELETE RESTRICT` em usuários com pedidos, cursos com matrículas, pedidos com pagamentos, matrículas com certificado |
| Toda chave estrangeira tem índice de apoio | verificado por teste |

### Decisões desta fase

- `audit_logs.actor_user_id` **não tem chave estrangeira**: a trilha é imutável e precisa sobreviver à remoção do usuário (descoberto em teste: com FK `ON DELETE SET NULL`, o gatilho de imutabilidade bloqueava a exclusão do usuário).
- (Fase 4, substituído na Fase 5) `users.cpf` foi renomeado para `cpf_hash`; ver [Autenticação (Fase 5)](#autenticação-fase-5).
- `users`: exclusão lógica (`status = DELETED` e `deleted_at` andam juntos).
- `roles` já nasce com SUPER_ADMIN, ADMIN, INSTRUCTOR e STUDENT. **`permissions` fica vazia**: a lista de permissões será definida junto com a autorização (Fase 5), e nada foi inventado antes.
- Fotografias (`title_snapshot`, `holder_name`, `course_title`) preservam o histórico de pedidos e certificados se o curso ou o nome mudar. CPF e e-mail nunca entram em `certificates`.
- ~~Um curso pode ter mais de uma avaliação~~ Desde a Fase 7 um curso tem **uma** avaliação (índice único em `exams.course_id`); o certificado usa uma tentativa aprovada dela.

### Como foi testado

Contra um **PostgreSQL 16.15 real** (testes em `apps/backend/test/db/`): todas as migrações são aplicadas num banco temporário e os testes de integridade tentam violar cada regra da tabela acima. Outros 6 testes conferem a paridade entre `schema.prisma` e o banco (tabelas, colunas, nulabilidade, enums, índices, chaves estrangeiras). Sem PostgreSQL disponível (variáveis `PGHOST`, `PGPORT`, `PGUSER`), esses testes são pulados e o relatório diz que foram pulados.

### O que NÃO foi verificado

- `prisma validate`, `prisma generate` e `prisma migrate deploy` **não foram executados** (a CLI do Prisma não estava disponível). A paridade é conferida por um leitor próprio do `schema.prisma`, que não é o validador oficial. Rode `npm run prisma:validate -w @zinidtech/backend` e relate qualquer erro.
- **Cuidado com `prisma migrate dev`:** ele compara o banco com o `schema.prisma` e pode propor remover os índices parciais, `CHECK`s e gatilhos que só existem no SQL. Nunca aceite uma migração gerada que apague essas estruturas. O fluxo seguro é criar novas pastas em `prisma/migrations/` escrevendo o SQL à mão e aplicar com `migrate deploy`. Esse comportamento não foi testado aqui.
- Desempenho com volume real de dados.
- Rotina de backup e restauração (Fase 12).

## Autenticação (Fase 5)

Migração `20260102000000_auth`. Testada num PostgreSQL 16 real (`test/db/auth.test.ts`, 19 testes) e conferida contra o `schema.prisma` pelos testes de paridade.

| Mudança | Detalhe |
|---|---|
| `users.cpf` → `users.cpf_hash` | HMAC-SHA256 (64 hex minúsculos) do CPF: índice cego, único. O CPF em claro nunca é gravado. |
| `users.cpf_encrypted` | CPF cifrado (AES-256-GCM, formato `v1.…`). `cpf_hash` e `cpf_encrypted` andam juntos (ambos nulos ou ambos preenchidos). |
| `users`: `failed_login_count`, `locked_until`, `password_changed_at`, `privacy_consent_at`, `privacy_policy_version` | Bloqueio de conta e consentimento (LGPD). |
| `user_sessions`: `last_used_at`, `revoked_reason` | Motivo restrito a uma lista (LOGOUT, LOGOUT_ALL, ROTATED, REUSE_DETECTED, PASSWORD_CHANGED, PASSWORD_RESET, ADMIN, USER_INACTIVE, SESSION_REVOKED); `revoked_at` e `revoked_reason` andam juntos. |
| Tabela `auth_tokens` | Tokens de confirmação de e-mail e de redefinição de senha: só o hash (único), tipo, validade posterior à criação, `used_at` (uso único). |
| Funções PL/pgSQL | `auth_issue_token` (invalida os anteriores do mesmo tipo), `auth_consume_token` (uso único atômico), `auth_rotate_session` (rotação com `FOR UPDATE` e detecção de reuso), `auth_revoke_user_sessions`, `auth_register_failed_login` (bloqueio). |

A tabela `permissions` continua **vazia**: a autorização usa apenas os quatro papéis (RBAC por papel). Permissões finas só serão criadas se alguma fase futura exigir; nada foi inventado.

`prisma validate`, `generate` e `migrate deploy` foram executados em 2026-12-11 (Prisma 7.10.1).

## Catálogo e progresso (Fase 6)

Migração `20260103000000_catalog`. Testada num PostgreSQL 16 real (`test/db/catalog.test.ts`, 17 testes) e conferida contra o `schema.prisma` pelos testes de paridade. Nenhuma tabela nova.

| Mudança | Detalhe |
|---|---|
| Categorias iniciais | As 7 da especificação (Redes de computadores, Programação, Desenvolvimento web, Segurança da informação, Telecomunicações, Infraestrutura de TI, Sistemas operacionais), na ordem do briefing |
| `courses.promo_price_cents`, `promo_starts_at`, `promo_ends_at` | Os três nulos ou preço promocional preenchido; preço promocional `>= 0` e **menor** que `price_cents`; fim posterior ao início |
| `lessons.is_required` | Padrão verdadeiro; define o que conta nos 80% da avaliação final |
| `lessons_published_content_check` | Aula publicada: VIDEO com `video_ref`, TEXT com `content`; FILE livre (o anexo é conferido pela API) |
| Gatilho `lessons_block_delete_with_progress` | Recusa apagar aula com progresso (inclusive em cascata ao apagar o módulo): o `ON DELETE CASCADE` destruiria o histórico |
| `catalog_add_module`, `catalog_add_lesson` | Posição `max + 1` atômica (bloqueia o pai) |
| `catalog_reorder_modules`, `catalog_reorder_lessons` | Reordenação exata (recusa lista faltando, repetida ou com item de outro pai) |
| `progress_record` | Confere matrícula do usuário (ativa e dentro da validade) e aula publicada do curso, e grava o progresso, num único comando atômico |

`prisma validate`, `generate` e `migrate deploy` foram executados em 2026-12-11 (Prisma 7.10.1).

## Avaliações (Fase 7)

Migração `20260104000000_exams`. Testada num PostgreSQL 16 real (`test/db/exams.test.ts`, 23 testes) e conferida contra o `schema.prisma` pelos testes de paridade. Nenhuma tabela nova: as de avaliação existem desde a migração inicial.

| Mudança | Detalhe |
|---|---|
| `exams_course_id_key` | Índice único: **uma avaliação por curso**. Substitui o índice comum `exams_course_id_idx` (redundante) |
| Gatilhos `exam_questions_lock` e `exam_options_lock` | Depois da primeira tentativa, recusam (`exam_locked`) inserir, alterar ou apagar questões e alternativas, mesmo por acesso direto |
| `exam_save_question` | Cria ou substitui questão e alternativas em uma operação atômica (posição `max + 1` com bloqueio da prova); exige 2 a 6 alternativas e exatamente 1 correta |
| `exam_set_status` | Publica só com conteúdo válido; devolve `ok`, `not_found` ou `incomplete` |
| `exam_start_attempt` | Confere matrícula (do usuário, ativa, dentro da validade) e prova publicada do curso; encerra tentativas vencidas; retoma a em andamento ou cria a próxima respeitando o limite. Serializa por matrícula |
| `exam_save_answer` | Só o dono, só em andamento, só até o prazo; alternativa precisa ser da questão, e a questão da prova |
| `exam_submit`, `exam_finalize`, `exam_close_expired` | Corrigem no banco: nota = 10 × pesos certos ÷ pesos totais (2 casas), aprovação ≥ nota mínima; `EXPIRED` quando passou do prazo. Idempotentes |

Todas as funções recebem o instante atual como parâmetro (o prazo é testável sem esperar). A regra dos 80% **não** está no banco: é conferida pela aplicação com a mesma função do progresso.

`prisma validate`, `generate` e `migrate deploy` foram executados em 2026-12-11 (Prisma 7.10.1).

## Pedidos e pagamentos (Fase 8)

Migração `20260105000000_orders`. Testada num PostgreSQL 16 real (`test/db/orders.test.ts`, 33 testes, inclusive concorrência) e conferida contra o `schema.prisma`. Nenhuma tabela nova.

| Item | Função |
|---|---|
| `payment_provider` ganhou `INTER`; `orders.expires_at`; `payments.payment_data` (jsonb) e `payments.expires_at` | Prazo do pedido e instruções do pagamento |
| Índice único parcial `payments_one_pending_per_order_idx` | Um pagamento `PENDING` por pedido (só no SQL, não no Prisma) |
| `order_create`, `orders_expire_stale` | Cria pedido atomicamente (verifica curso, matrícula e pedido pendente; total 0 → pago e matriculado); vence pedidos antigos |
| `payment_register`, `payment_apply` | Registra a cobrança; aplica o estado confirmado pelo gateway (idempotente, confere valor, trata duplicidade, pedido vencido/cancelado, reembolso) |
| `order_cancel`, `order_refund` | Cancela pendente; reembolsa pedido pago e cancela as matrículas |
| `webhook_record`, `webhook_finish` | Idempotência por (provedor, id do evento) |
| `enrollment_admin_grant`, `enrollment_set_status`, `enrollment_open` | Liberação administrativa e transições; uma matrícula em aberto por aluno e curso (bloqueio da linha do usuário) |

As funções recebem a hora (`p_now`) por parâmetro para serem testáveis.

## Certificados

Migração `20260106000000_certificates`: emissão e revogação atômicas (`certificate_issue`, `certificate_revoke`), com as cinco condições conferidas dentro da transação, com a matrícula bloqueada. Regras e testes em [`CERTIFICATES.md`](CERTIFICATES.md).

## Painel (migração 0007)

`20260107000000_admin_reports` cria duas funções só de leitura, sem tabelas novas: `admin_dashboard(agora)` e `admin_sales_report(de, ate, 'day'|'month')`. As definições de venda, faturamento e pendente estão em [`ADMIN.md`](ADMIN.md). Testadas em PostgreSQL real. O número de pedidos de suporte em aberto **não** vem desta função: o painel o busca no módulo de suporte.

## Suporte ao aluno (migração 0008)

`20260108000000_support`: tabelas `support_tickets` (pedido: aluno, assunto, título, situação `OPEN`/`ANSWERED`/`CLOSED`) e `support_messages` (mensagens do aluno e da equipe), com restrições de tamanho (título 3–120, mensagem 2–4000), `closed_at` coerente com a situação e índices de apoio. Funções atômicas: `support_open_ticket` (limite de pedidos em aberto, com o aluno bloqueado durante a conta) e `support_add_message` (grava a mensagem e ajusta a situação; recusa pedido encerrado e escrita no pedido de outro aluno). Regras em [`SUPPORT.md`](SUPPORT.md). Testadas em PostgreSQL real (`test/db/support.test.ts`, 11 testes, inclusive envio simultâneo).
