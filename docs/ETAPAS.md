# Etapas da Academy

Histórico do que foi feito em cada etapa, só da Academy. Cada etapa foi feita após autorização explícita. A numeração é a do projeto original (a etapa 3, o site institucional, pertence ao repositório `zinidtech`). Cada item aponta o documento com os detalhes; as limitações de cada etapa estão nesses documentos e nada aqui afirma mais do que eles.

## Etapa 1: arquitetura e estrutura
Monorepositório com npm workspaces, convenções, Docker Compose local (PostgreSQL e Mailpit), `.env.example`. Docs: [`ARCHITECTURE.md`](ARCHITECTURE.md), [`INSTALLATION.md`](INSTALLATION.md), [`DEPLOYMENT.md`](DEPLOYMENT.md).

## Etapa 2: identidade visual
Submarca Academy (logotipos, ícones) e tokens de design (`packages/ui`, `assets/branding/academy`). As diretrizes de marca ficam no repositório `zinidtech`.

## Etapa 4: backend e banco de dados
Núcleo da API independente do Express (rotas, CORS, limites, erros, envelope, OpenAPI) e modelagem em PostgreSQL com restrições, índices e gatilhos, testados em PostgreSQL 16 real. Docs: [`API.md`](API.md), [`DATABASE.md`](DATABASE.md).

## Etapa 5: autenticação e usuários
Cadastro, confirmação de e-mail, login, refresh com rotação e detecção de reuso, recuperação de senha, perfil, sessões, RBAC (SUPER_ADMIN, ADMIN, INSTRUCTOR, STUDENT), CPF cifrado com índice cego (LGPD). Doc: [`AUTHENTICATION.md`](AUTHENTICATION.md). Limite: Argon2 real e SMTP não foram executados.

## Etapa 6: cursos, módulos, aulas e progresso
Vitrine, administração do catálogo, preço promocional, progresso com a regra dos 80%. Doc: [`COURSES.md`](COURSES.md). Limite: sem vídeo e sem envio de arquivos (provedores não escolhidos).

## Etapa 7: avaliações
Uma avaliação por curso, correção no servidor por funções SQL atômicas, gabarito nunca enviado ao aluno, tentativas e prazo. Doc: [`EXAMS.md`](EXAMS.md).

## Etapa 8: pedidos, pagamentos e matrículas
Núcleo neutro de gateway (pedidos, webhooks idempotentes, reembolso total, matrículas, liberação administrativa) e adaptador do Banco Inter só PIX (sem uso: a API não atende MEI). Doc: [`PAYMENTS.md`](PAYMENTS.md).

### Etapa 8b: adaptador do Mercado Pago (2026-12-10)
Adaptador de PIX do Mercado Pago pela API Orders (cobrança, consulta, cancelamento, reembolso total, webhook com assinatura HMAC), registrado antes do Inter. Limite: **nunca foi executado contra o Mercado Pago**; precisa da validação com credenciais de teste descrita em [`PAYMENTS.md`](PAYMENTS.md). Sem cartão (exige o formulário seguro do Mercado Pago no site) e sem boleto.

## Etapa 9: certificados
Emissão atômica em SQL, PDF com QR Code gerado no backend, validação pública, revogação. Doc: [`CERTIFICATES.md`](CERTIFICATES.md). Limite: sem textos oficiais, assinatura nem carimbo da empresa (não inventados).

## Etapa 10: Academy do aluno
Aplicação estática em TypeScript sem framework: catálogo, compra, aulas, avaliação, certificados, pedidos, perfil, validação pública. Doc: [`ACADEMY-WEB.md`](ACADEMY-WEB.md). Limite: sem vídeo, sem anexos, só PIX; só testada em Chrome.

## Etapa 11: painel administrativo
Painel (números e relatório de vendas), cursos, aulas, avaliações, pedidos, matrículas, certificados, usuários e auditoria, em `/admin`. Doc: [`ADMIN.md`](ADMIN.md). Na separação, as telas de serviços, mensagens e configurações do site institucional saíram daqui.

## Separação e suporte ao aluno (2026-12-10)
A Academy passou a ter repositório, API e banco próprios, sem nada do institucional, e ganhou o suporte ao aluno (pedidos com conversa e painel de atendimento). Docs: [`SEPARACAO.md`](SEPARACAO.md), [`SUPPORT.md`](SUPPORT.md).

Verificado ao fechar esta etapa, neste ambiente: suíte do backend com PostgreSQL real, 491 testes, 0 falhas; suíte da Academy, 189 testes, 0 falhas; verificação de tipos sem erros nos dois; 22 de 22 verificações em Chrome real do suporte.

## Etapa 12: segurança, testes e implantação (2026-12-10, em parte)
Revisão de segurança, configuração de produção mais rígida (a API recusa subir sem `TRUST_PROXY` explícito, sem origens `https` ou sem SMTP), pasta `deploy/` (Docker Compose de produção, proxy Caddy com TLS, backup com verificação, teste de restauração, limpeza de tokens e sessões), manual de implantação e documentos [`SECURITY.md`](SECURITY.md) e [`LGPD.md`](LGPD.md).

Verificado, neste ambiente: suíte do backend com PostgreSQL real, 546 testes, 0 falhas; suíte da Academy, 189, 0 falhas; verificação de tipos sem erros nos dois; testes do conversor de cabeçalhos do Caddy, 2 de 2; backup, restauração e manutenção executados contra um PostgreSQL local, inclusive os casos de falha.

**Não verificado:** construção das imagens Docker, subida do compose, Caddy, envio SMTP real, Mercado Pago real. Em 2026-12-11, com rede liberada, o `package-lock.json` foi gerado e o backend passou a rodar com as dependências reais instaladas: 557 testes, 0 falhas (após atualizar `nodemailer` 10, `zod` 4 e `prisma` 7; `npm audit` com 0 alertas). Fluxo completo exercitado contra a API real com Prisma 7 e PostgreSQL local: catálogo, prova, pedido, matrícula, progresso, nota, certificado (PDF, validação, revogação), suporte e painel, 41 de 41 verificações (script de uso único, não versionado). Prisma, migrações, Argon2 e Express foram exercitados contra um PostgreSQL local (criação do administrador, subida da API, login), ver DEPLOYMENT.md. **Faltam:** texto da política de privacidade e dos termos (da empresa), exportação e exclusão de dados do titular (não existem), monitoramento. Ver [`DEPLOYMENT.md`](DEPLOYMENT.md).

Cobertura dos itens de teste pedidos para a fase (cadastro, login, permissões, matrículas, webhooks, expiração de acesso, progresso, avaliações, certificados, QR, revogação): vêm das suítes das etapas anteriores, sem teste novo nesta fase. **Responsividade** só foi vista em Chrome real, em tamanho de celular, nas telas do suporte; não há teste automatizado de responsividade.

### Mudança de endereço da API (2026-12-11)
A API passou de `api.zinidtech.com.br` para `cursos.zinidtech.com.br/api` (mesma origem da Academy), porque cada produto da ZinidTech terá a sua própria API e um subdomínio `api` pareceria uma API geral. Mudaram: Caddyfile (um domínio, `/api/*` vai para a API), compose de produção (sem `API_DOMAIN`), padrão de `API_URL` (mesma origem), webhook do Mercado Pago (`https://cursos.zinidtech.com.br/api/v1/webhooks/payments/mercado_pago`) e documentos. Os caminhos da API (`/api/v1/...`) não mudaram. O Caddyfile novo **não foi executado**.

## Revisão geral (2026-12-11)
Resultado e lista do que ficou para trás em [`REVISAO.md`](REVISAO.md).

## Próximas etapas (não iniciadas)
- Cartão no Mercado Pago pelo formulário seguro dele (precisa de autorização).
- Chatbot de perguntas frequentes, opcional (ver [`SUPPORT.md`](SUPPORT.md)).
- Pendências conhecidas: provedor de vídeo e arquivos, e-mail transacional, hospedagem, textos de privacidade e da empresa, anti-robô no cadastro, e a primeira execução real de Express, Prisma, Argon2, SMTP e Docker.
