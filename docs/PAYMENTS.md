# Pedidos, pagamentos e matrículas (Fase 8)

**Estado:** o **núcleo neutro de gateway** está implementado em `apps/backend`: pedidos, registro de pagamentos, webhooks idempotentes, reembolso total, cancelamento, expiração e matrículas (por pagamento e por liberação administrativa). Há um **adaptador do Banco Inter só para PIX** (`src/payments/inter/`), escrito a partir do padrão da API Pix do Banco Central e de fontes públicas, porque a documentação oficial completa do Inter não pôde ser lida. **O adaptador NUNCA foi executado contra o Inter**: precisa ser validado no sandbox (seção [Validação no sandbox do Inter](#validação-no-sandbox-do-inter)). Sem as variáveis `INTER_*`, nenhum gateway é registrado: gerar pagamento responde **503** e o webhook **404**. **Boleto não está implementado.**

As regras, as rotas e as funções SQL (em PostgreSQL 16 real) são testadas. **Não foram executados** neste desenvolvimento: o repositório Prisma (`src/infra/prisma/order-repositories.ts`), a camada Express, o SMTP, o Argon2 e o Docker. Veja [O que não foi verificado](#o-que-não-foi-verificado).

## O que existe e o que não existe

| Existe | Não existe (e por quê) |
|---|---|
| Pedido de 1 a 10 cursos; preço calculado no servidor (`effectivePrice`, o mesmo da vitrine, com promoção) e fixado no pedido | **Boleto no Inter** (API de Cobrança v3): o formato dela não foi verificado; o adaptador atende só PIX |
| **Adaptador Inter (PIX)**: cobrança imediata (`PUT /pix/v2/cob/{txid}`), consulta, cancelamento, devolução total, token OAuth com mTLS e renovação, webhook por token na URL; testado só contra um Inter **simulado** | |
| Interface `PaymentGateway` (criar cobrança, consultar, cancelar, reembolsar, validar webhook) e registro de adaptadores | **Cartão de crédito**: o Inter provavelmente oferece só PIX e boleto (não verificado); o método existe no contrato, sem adaptador que o atenda (responde 503) |
| Webhook idempotente por (provedor, id do evento), confirmando **sempre por consulta ao gateway** | **Reembolso parcial**: só reembolso total (sem tabela de reembolsos) |
| Pedido gratuito (total 0): pago e matriculado na hora | **Expiração por tarefa agendada**: a expiração é "preguiçosa" (acontece quando o próprio aluno consulta/cria pedido); não há cron |
| Reembolso total (gateway primeiro, depois o banco), cancelamento de pedido pendente, expiração (`ORDER_TTL_HOURS`, padrão 48 h) | **Política de reembolso / direito de arrependimento (CDC, 7 dias)**: não aplicada automaticamente; reembolso é decisão do administrador |
| Matrículas: por pagamento e por liberação administrativa (vitalícia ou temporária 30/90/180/365/personalizada), suspensão, reativação e cancelamento, tudo auditado | Status `EXPIRED` automático: uma matrícula ativa vencida **não dá acesso** (`hasAccess=false`), e é marcada `EXPIRED` quando o aluno volta a comprar |
| Histórico: `GET /me/orders` (aluno) e `GET /admin/orders` (admin) | Certificados: Fase 9 (não autorizada ainda) |

## Regras de negócio

**O acesso nunca vem do frontend.** Só se libera matrícula quando o gateway confirma o pagamento. O endpoint de pagar apenas gera a cobrança; nada nele libera acesso.

**O corpo do webhook não decide nada.** Fluxo: (1) o adaptador valida a autenticidade (`verifyWebhook`); sem autenticidade → **401** e o evento **não** é gravado; (2) o evento é gravado em `payment_webhook_events` (idempotência por provedor + id do evento; repetido e já processado → 200 sem refazer); (3) o estado real do pagamento é **consultado no gateway** (`fetchPayment`); (4) o resultado é aplicado por `payment_apply`, atômica no banco. Falha ao consultar o gateway → **502** e o evento fica `RECEIVED`: a próxima entrega reprocessa.

**Resultados problemáticos** (valor pago diferente do pedido, pagamento duplicado, pedido já cancelado): o evento fica `FAILED`, a resposta é 200 (evita reenvio infinito) e o log registra `payments.needs_review`. Pagamento desconhecido: `IGNORED`.

**Pagamento tardio.** Em pedido `EXPIRED`, o pagamento confirmado **ainda libera** o acesso (o aluno pagou). Em pedido `CANCELLED`, só confirma o pagamento e sinaliza para **reembolso manual**.

**Pedidos.** Um pagamento `PENDING` por pedido (índice único parcial, só no SQL) e um pedido pendente por aluno e curso. Quem já tem matrícula em aberto no curso não compra de novo. O cliente informa só os cursos; o total vem do servidor. Valores em **centavos**.

**Matrículas.** Uma em aberto (`ACTIVE`/`SUSPENDED`) por aluno e curso. Transições do administrador: `ACTIVE → SUSPENDED|CANCELLED`, `SUSPENDED → ACTIVE|CANCELLED`; `CANCELLED` e `EXPIRED` são definitivas (libera-se uma nova). Reembolso cancela as matrículas do pedido. Liberação administrativa grava quem liberou e entra na auditoria; `accessType`/`accessDays` sobrescrevem o padrão do curso (temporário exige prazo).

**Privacidade.** O CPF do pagador é descriptografado só no momento da chamada ao gateway e **nunca** é registrado em log. Aos alunos não são expostos ids do gateway; as instruções de pagamento (PIX copia e cola, linha digitável) só aparecem enquanto o pagamento está pendente. Credenciais ficam só em variáveis de ambiente/arquivos fora do repositório.

## Adaptador do Banco Inter (PIX)

Arquivos: `src/payments/inter/gateway.ts` (regras e chamadas), `transport.ts` (HTTPS com certificado de cliente), `from-config.ts`; script `npm run inter:webhook`.

- **Autenticação:** OAuth 2.0 `client_credentials` com o certificado mTLS da integração; token guardado em memória (o Inter limita o endpoint de token, então ele é reaproveitado) e renovado ao vencer ou ao receber 401.
- **Cobrança:** `PUT /pix/v2/cob/{txid}` com `txid` de 32 caracteres derivado da chave de idempotência (repetir a chamada devolve a mesma cobrança), valor em reais com 2 casas montado **sem ponto flutuante**, prazo igual ao do pedido, `devedor` só quando há CPF válido.
- **Confirmação:** o estado vem de `GET /pix/v2/cob/{txid}`. `CONCLUIDA` só confirma se houver o registro do Pix recebido, e o valor considerado é o **efetivamente pago** (divergência do pedido é sinalizada pelo núcleo). Situação desconhecida gera erro, nunca palpite.
- **Webhook:** o Inter **não assina** as notificações. A autenticidade é um **segredo na URL** (`?token=`, `INTER_WEBHOOK_TOKEN`, 32+ caracteres, comparado em tempo constante); o corpo nunca decide, o estado é sempre consultado. O Inter também autentica por certificado de cliente na camada TLS, mas isso não é verificado aqui (a API roda atrás de proxy). Devolução recebe id de evento próprio. Notificações com vários Pix geram vários eventos.
- **Reembolso:** devolução total (`PUT /pix/v2/pix/{e2eId}/devolucao/{id}`), só com exatamente um Pix recebido; parcial é recusado. Se o Inter responder `EM_PROCESSAMENTO`, o pedido já é marcado como reembolsado (a conclusão não é acompanhada).
- **Privacidade:** mensagens de erro têm só o código HTTP e o título do erro, sem o corpo da resposta; o evento gravado não inclui dados do pagador.

### Validação no sandbox do Inter

Passo a passo para quem tem a conta (o assistente não consegue fazer isto):

1. No Internet Banking PJ: Soluções para sua empresa → Nova integração, marcando as permissões de **Pix** (cobrança imediata, consulta, devolução, webhook). Baixe o `.crt` e o `.key`, ative a integração e guarde os arquivos **fora do repositório**. Cadastre uma chave Pix na conta.
2. Preencha as variáveis `INTER_*` (ver `.env.example`) com `INTER_ENV=sandbox`; gere `INTER_WEBHOOK_TOKEN` com `openssl rand -hex 32`.
3. Suba a API e rode `PUBLIC_URL=https://<url pública https> npm run inter:webhook -w apps/backend` (o Inter exige https acessível pela internet).
4. Crie um pedido e gere o PIX; confira se `pixCopiaECola` vem na resposta. Simule o pagamento no sandbox (o Inter oferece simulação) e confira: webhook recebido, pedido `PAID`, matrícula ativa.
5. Teste reembolso, cancelamento e uma notificação repetida. Se algo divergir do esperado, **o ajuste é no adaptador**; me envie a resposta do Inter **sem** dados pessoais, segredos ou certificados.

## Decisão sobre o gateway (2026-12-09)

O atendimento do Banco Inter respondeu ao responsável pelo projeto que, **por enquanto, o Inter não disponibiliza a API para clientes MEI**. Portanto o adaptador do Inter (`src/payments/inter/`) **não pode ser usado** com a conta atual: ele fica no código, desativado (só liga com as variáveis `INTER_*`). O candidato escolhido para o próximo adaptador é o **Mercado Pago** (o responsável já tem conta); o Asaas segue como alternativa. **Nenhum adaptador do Mercado Pago foi escrito ainda** e depende de autorização.

Taxas citadas em pesquisa (a confirmar no painel do Mercado Pago para a conta, podem mudar e variar para MEI): PIX 0,99%; cartão de crédito de 4,98% (recebimento na hora) a cerca de 2,95% (30 dias); boleto R$ 3,49. Asaas (informação divergente entre fontes): R$ 2,15 por PIX ou boleto; cartão à vista R$ 0,49 + 2,99%.

Pendência de negócio: a conta que recebe precisa estar ligada ao **CNPJ ativo** da empresa (a conta do Mercado Pago aberta num CNPJ já baixado não serve).

## Preços iniciais sugeridos (exemplo, não validado)

Sugestões de partida para a vitrine, com base numa pesquisa rápida de preços de cursos livres. **São opinião, não números validados**; o preço final é decisão do responsável e é cadastrado no painel/API em centavos (`priceCents`). Plano: entrar com preço baixo e subir depois, com depoimentos e alunos formados.

| Curso (40 h cada) | Preço inicial | `priceCents` |
|---|---|---|
| Projetista FTTH | R$ 196,99 | 19699 |
| Planilhas (Google Sheets, Excel e LibreOffice) | R$ 66,99 | 6699 |
| Programação: Java | R$ 96,99 | 9699 |
| Programação: JavaScript | R$ 96,99 | 9699 |
| Programação: Python | R$ 96,99 | 9699 |

Referências observadas: FTTH de R$ 80 a R$ 990 (maioria de R$ 315 a R$ 630); planilhas de grátis (Curso em Vídeo, 40 h) a R$ 297; programação com muito conteúdo grátis e certificado pago a partir de R$ 59,90. Em planilhas e programação o diferencial precisa ser conteúdo e suporte, não só preço.

## Rotas

Aluno: `POST/GET /api/v1/me/orders`, `GET /me/orders/:id`, `POST /me/orders/:id/payments` (201 novo, 200 já existente), `POST /me/orders/:id/cancel`. Webhook: `POST /api/v1/webhooks/payments/:provider` (sem autenticação de usuário, CORS desativado). Administração: `GET /admin/orders`, `GET /admin/orders/:id`, `POST /admin/orders/:id/cancel`, `POST /admin/orders/:id/refund`, `GET/POST /admin/enrollments`, `GET/PATCH /admin/enrollments/:id`. Detalhes no Swagger (`/docs`) e em [`API.md`](API.md).

## Decisões do projeto (não vêm da especificação)

- Gateway neutro, com adaptador do Banco Inter só para PIX (a conta do responsável é Banco Inter PJ; Asaas e Mercado Pago não serão usados). Boleto fica para depois.
- Autenticidade do webhook por segredo na URL, por falta de assinatura no Inter.
- Prazo de pedido pendente: 48 h (`ORDER_TTL_HOURS`, de 1 a 720).
- Reembolso apenas total; expiração preguiçosa; pagamento tardio em pedido vencido libera acesso.

## O que não foi verificado

- **Nenhuma chamada real ao Inter.** Os testes usam um Inter simulado escrito por mim com as mesmas suposições do adaptador, então **não provam** que o Inter responde assim. Não verificados na documentação oficial (página só em parte legível): nomes exatos dos escopos do token, formato do corpo do token, formato do callback de Pix, códigos HTTP de repetição de `txid` e de devolução, e o comportamento de `EM_PROCESSAMENTO` na devolução. O `FakeGateway` dos testes existe só em `test/`.
- Uma fonte de terceiros afirma que a API do Inter **não vale para conta MEI**: confirme com o Inter se a conta do CNPJ tem acesso à API antes de investir tempo.
- `INTER_CERT_FILE`/`INTER_KEY_FILE` são lidos na subida da API; o transporte mTLS (`node:https`) nunca foi executado. O certificado vale cerca de 1 ano (sandbox: menos); renová-lo é tarefa manual.
- O repositório Prisma (`order-repositories.ts`) não foi executado: as funções SQL que ele chama foram testadas em PostgreSQL real, e um teste confere os nomes e tipos do SQL bruto e dos campos contra o banco e o `schema.prisma`.
- Camada Express (captura do corpo bruto `rawBody` para assinaturas), Argon2, SMTP e Docker não executados.
- Política de reembolso e direito de arrependimento (CDC) são questões jurídicas/comerciais em aberto.
