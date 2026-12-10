# Autenticação, usuários e proteção de dados (Fase 5)

**Estado:** implementada em `apps/backend`. A lógica (serviços, JWT, rotação de tokens, RBAC, regras do banco) é testada. **Não foram executados** neste desenvolvimento: o adaptador Argon2 (`src/infra/argon2-hasher.ts`), os repositórios Prisma de autenticação (`src/infra/prisma/auth-repositories.ts`), a camada Express e o envio SMTP. Veja [O que não foi verificado](#o-que-não-foi-verificado).

## Visão geral

| Item | Como funciona |
|---|---|
| Cadastro | Nome, e-mail, CPF (dígitos verificadores), senha e aceite da política de privacidade. A conta nasce `PENDING` como `STUDENT` e só entra depois de confirmar o e-mail. |
| Papéis | `SUPER_ADMIN`, `ADMIN`, `INSTRUCTOR`, `STUDENT`. Cadastro público só cria `STUDENT`. |
| Senha | Argon2id (m=19456 KiB, t=2, p=1, recomendação OWASP). Mínimo 10 e máximo 128 caracteres; recusa senhas comuns, só números, caractere repetido e senha que contenha a parte local do e-mail. |
| Token de acesso | JWT HS256, 15 min (configurável, máx. 1 h). Implementação própria sobre `node:crypto`, estrita: cabeçalho exato, recusa `alg: none`, comparação em tempo constante, valida `exp`, `iat`, `iss`, `aud`, `sub`, `sid`. |
| Refresh token | Aleatório opaco (256 bits), 30 dias, **uso único** (rotação). Só o HMAC-SHA256 é gravado (chave `JWT_REFRESH_SECRET`). |
| Sessão | Cada login cria uma sessão (`user_sessions`) com user-agent, IP, datas e motivo de encerramento. O token de acesso só vale enquanto a sessão estiver aberta **no banco**. |
| Papel | Lido do banco a cada requisição, **não do token**: rebaixar, suspender ou encerrar a sessão vale na hora. |

## Fluxos

**Cadastro → confirmação → login.** `POST /auth/register` responde sempre a mesma coisa (201) para dados válidos, exista ou não conta com aquele e-mail/CPF (anti-enumeração). Quem já tem conta recebe um e-mail avisando, com atalho para redefinir a senha. O e-mail de confirmação traz um link de uso único (24 h). O login de conta `PENDING` só responde `403 EMAIL_NOT_VERIFIED` depois de a senha estar correta.

**Rotação do refresh token.** `POST /auth/refresh` troca o refresh token por um novo par. O token antigo passa a `ROTATED`. Se um token já rotacionado for apresentado de novo (sinal de roubo), **toda a família de sessões é revogada** e o evento é auditado. A operação é uma função PL/pgSQL com `FOR UPDATE`: duas requisições simultâneas com o mesmo token não conseguem ambas rotacionar (testado com duas conexões reais).

**Bloqueio de conta.** Após `AUTH_MAX_FAILED_LOGINS` (5) senhas erradas seguidas, a conta fica bloqueada por `AUTH_LOCK_MINUTES` (15). Durante o bloqueio até a senha certa é recusada, com a mesma resposta genérica. Senha atual errada em `change-password` também conta (um token de acesso roubado não serve para adivinhar a senha).

**Recuperação de senha.** `POST /auth/forgot-password` tem resposta idêntica para e-mail existente ou não; no máximo um envio por minuto por conta; link de uso único válido por 30 min; um novo pedido invalida o anterior. `POST /auth/reset-password` troca a senha, **encerra todas as sessões**, desbloqueia a conta e avisa por e-mail.

**Troca de senha.** `POST /auth/change-password` exige a senha atual, encerra as **outras** sessões (a atual continua) e avisa por e-mail.

**Tempo de resposta.** Login de e-mail inexistente (ou conta bloqueada) executa uma verificação Argon2 "de mentira" para não revelar a existência da conta pelo tempo. E-mails são enviados em segundo plano pelo mesmo motivo.

## Administração de usuários

| Regra | Detalhe |
|---|---|
| `GET /users`, `GET /users/:id` | `ADMIN` e `SUPER_ADMIN`. Nunca devolvem CPF. |
| Suspender/reativar (`PATCH /users/:id/status`) | `ADMIN` gerencia `INSTRUCTOR` e `STUDENT`; `SUPER_ADMIN` gerencia qualquer outro. Ninguém altera a si mesmo. Suspender encerra todas as sessões. |
| Alterar papel (`PATCH /users/:id/role`) | Somente `SUPER_ADMIN`; não altera o próprio papel; mantém ao menos um `SUPER_ADMIN` ativo. |
| Auditoria | Toda ação administrativa e eventos de segurança (login falho, bloqueio, reuso de refresh, troca de senha) gravam em `audit_logs`, **sem dados pessoais** (só ids, ação e metadados técnicos). |

**Primeiro administrador.** Não existe rota pública para criá-lo. Use o script (a senha vem do ambiente, não de argumento, para não ficar no histórico do shell):

```bash
ADMIN_NAME="Nome Sobrenome" ADMIN_EMAIL=voce@exemplo.com.br ADMIN_PASSWORD='<senha forte>' \
  npm run create-admin -w @zinidtech/backend
```

## LGPD e proteção de dados

- **CPF:** nunca gravado em texto puro. `users.cpf_encrypted` guarda o valor cifrado com AES-256-GCM (formato `v1.<iv>.<tag>.<texto>`, versão permite trocar de chave depois); `users.cpf_hash` é um HMAC-SHA256 com chave própria (índice cego) que garante unicidade sem expor o número. A API só devolve o CPF **mascarado** no perfil do próprio usuário. O CPF não aparece em listagens, logs, certificados ou e-mails.
- **Consentimento:** o cadastro exige o aceite da política de privacidade e grava data e versão (`privacy_consent_at`, `privacy_policy_version`). A versão fica vazia até a política ser publicada (`PRIVACY_POLICY_VERSION`). **A política de privacidade em si ainda não existe**; é um texto da empresa que não foi inventado.
- **Minimização:** o perfil só permite alterar nome e telefone. E-mail, CPF, papel e situação não mudam por esta rota.
- **Logs:** não registram senha, tokens, CPF nem e-mail (há teste que procura esses valores nos logs).
- **Respostas** de autenticação têm `Cache-Control: no-store`.

## Configuração

Variáveis obrigatórias: `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` (≥ 32 caracteres e diferentes entre si), `CPF_ENCRYPTION_KEY` (32 bytes em base64) e `CPF_HASH_KEY` (≥ 32 bytes em base64). Detalhes e comandos de geração no `.env.example`. A API **recusa subir** com chaves ausentes ou inválidas, sem imprimir os valores.

Atenção operacional:
- Perder a `CPF_ENCRYPTION_KEY` impede ler os CPFs gravados. Guarde cópia em local seguro, separada do banco.
- Trocar a `CPF_HASH_KEY` quebra a unicidade do CPF para registros antigos (exigiria recalcular os hashes).
- Trocar a `JWT_REFRESH_SECRET` invalida todas as sessões e links pendentes.
- Trocar a `JWT_ACCESS_SECRET` derruba os tokens de acesso em uso (os usuários renovam pela sessão).

## Decisões e limitações conhecidas

- **Auditoria não é transacional** com a ação: se o registro falhar, a ação já ocorreu e o erro é logado (`audit.failed`). Aceito para esta fase.
- Cadastro com **CPF já existente e e-mail diferente** não cria nada e responde igual a um cadastro novo (anti-enumeração); o dono do CPF não é avisado, pois o e-mail do cadastro é de outra pessoa.
- Na redefinição de senha, a regra "senha não contém o e-mail" não é aplicada: a política é validada antes de consumir o token, quando ainda não se sabe de quem é a conta. As demais regras valem.
- Limite de tentativas **em memória** (por instância da API). Com mais de uma instância, use armazenamento compartilhado (Redis) — Fase 12.
- Sessões renovadas por refresh **não têm teto absoluto**: quem usa continuamente permanece logado. Um teto (ex.: 90 dias) pode ser adicionado.
- **Limpeza** de tokens e sessões expiradas não é agendada (as tabelas crescem devagar; tarefa da Fase 12).
- Os links dos e-mails apontam para `ACADEMY_URL/verificar-email?token=` e `ACADEMY_URL/redefinir-senha?token=`. **Essas páginas serão criadas na Fase 10** (Academy); até lá os links não abrem uma tela.
- Sem captcha (provedor ainda não definido) e sem autenticação em dois fatores.
- Login social e "lembrar de mim" não fazem parte desta fase.

## Como foi testado

- **Banco real (PostgreSQL 16):** `test/db/auth.test.ts` (19 testes) — CPF, restrições das sessões e tokens, emissão e consumo de tokens, rotação, reuso, **corridas com duas conexões simultâneas**, revogação em lote e bloqueio de conta.
- **Primitivas:** `test/security/security.test.ts` (20 testes) — JWT (adulteração, `alg: none`, expiração, emissor/audiência), tokens opacos, CPF (validação, máscara, cifragem e índice cego), política de senha.
- **Serviços e rotas:** `test/unit/auth.test.ts` (39 testes) — todos os fluxos acima de ponta a ponta no núcleo HTTP, com repositórios em memória que reproduzem as regras do SQL.

## O que não foi verificado

- **Argon2id real:** o pacote `argon2` não estava instalado; o adaptador é código não executado. Os testes usam um hasher falso. Depois do `npm install`, valide manualmente: crie o primeiro administrador com `create-admin` e faça login pela API; `npm run backend:test` **não** cobre o adaptador.
- **Repositórios Prisma de autenticação:** as consultas (`$queryRaw` chamando as funções SQL, `findUnique`, `update`) nunca passaram pelo Prisma Client. As funções SQL em si **foram testadas** no PostgreSQL. Risco típico: conversões de tipo (`uuid`, `inet`, enum) em `$queryRaw`.
- **Express, Helmet, Nodemailer/SMTP e Swagger UI** (como na Fase 4).
- Carga, desempenho do Argon2 sob concorrência (ele usa memória: 19 MiB por verificação) e o tempo de resposta real entre conta existente e inexistente.
