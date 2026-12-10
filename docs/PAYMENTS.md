# Pedidos, pagamentos e matrículas

> **Gateway atual: Mercado Pago (PIX, API Orders).** O adaptador está em `src/payments/mercadopago/` e é o único que o projeto pretende usar. **Nunca foi executado contra o Mercado Pago**: precisa ser validado com as credenciais de teste (seção [Adaptador do Mercado Pago](#adaptador-do-mercado-pago-pix)). O adaptador do Inter permanece no código, **desativado e sem uso** (a conta MEI não tem acesso à API do Inter); as seções do Inter abaixo são histórico. Cartão e boleto **não estão implementados**.

**Estado:** o **núcleo neutro de gateway** está implementado em `apps/backend`: pedidos, registro de pagamentos, webhooks idempotentes, reembolso total, cancelamento, expiração e matrículas (por pagamento e por liberação administrativa). Há um **adaptador do Banco Inter só para PIX** (`src/payments/inter/`), escrito a partir do padrão da API Pix do Banco Central e de fontes públicas, porque a documentação oficial completa do Inter não pôde ser lida. **O adaptador NUNCA foi executado contra o Inter**: precisa ser validado no sandbox (seção [Validação no sandbox do Inter](#validação-no-sandbox-do-inter)). Sem as variáveis `INTER_*`, nenhum gateway é registrado: gerar pagamento responde **503** e o webhook **404**. **Boleto não está implementado.**

As regras, as rotas e as funções SQL (em PostgreSQL 16 real) são testadas. **Não foram executados** neste desenvolvimento: o repositório Prisma (`src/infra/prisma/order-repositories.ts`), a camada Express, o SMTP, o Argon2 e o Docker. Veja [O que não foi verificado](#o-que-não-foi-verificado).

## O que existe e o que não existe

| Existe | Não existe (e por quê) |
|---|---|
| Pedido de 1 a 10 cursos; preço calculado no servidor (`effectivePrice`, o mesmo da vitrine, com promoção) e fixado no pedido | **Boleto no Inter** (API de Cobrança v3): o formato dela não foi verificado; o adaptador atende só PIX |
| **Adaptador Mercado Pago (PIX, API Orders)**: cobrança, consulta, cancelamento, reembolso total e webhook assinado; testado só contra um Mercado Pago **simulado**. **Adaptador Inter (PIX, sem uso)**: cobrança imediata (`PUT /pix/v2/cob/{txid}`), consulta, cancelamento, devolução total, token OAuth com mTLS e renovação, webhook por token na URL; testado só contra um Inter **simulado** | |
| Interface `PaymentGateway` (criar cobrança, consultar, cancelar, reembolsar, validar webhook) e registro de adaptadores | **Cartão de crédito**: o método existe no contrato, mas nenhum adaptador o atende (responde 503); o Mercado Pago permite, com o formulário seguro dele no site (etapa futura) |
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

## Adaptador do Mercado Pago (PIX, API Orders)

Arquivos: `src/payments/mercadopago/gateway.ts` (regras e chamadas), `from-config.ts`, e o transporte HTTPS comum `src/payments/fetch-transport.ts`. Escrito a partir da documentação pública do Mercado Pago para a **API Orders** (`/v1/orders`, Checkout Transparente): criar, consultar, cancelar e reembolsar order, status da order e assinatura do webhook. Foi escolhida a Orders (e não a API de Payments) porque o Mercado Pago informa que a Payments só receberá correções e que as novidades vêm na Orders. Na criação da aplicação no painel, escolha **API de Orders**.

- **Ativação:** variáveis `MERCADOPAGO_ACCESS_TOKEN` e `MERCADOPAGO_WEBHOOK_SECRET` (as duas juntas, só no ambiente, nunca no repositório ou em conversa). Sem elas o gateway não é registrado (pagar responde 503). Se o Mercado Pago e o Inter estiverem configurados, o Mercado Pago atende o PIX.
- **Identificador:** o que o sistema guarda como "id do pagamento" é o **id da order** (`ORD...`): é o que a consulta, o cancelamento, o reembolso e o webhook usam.
- **Cobrança:** `POST /v1/orders` com `type: online`, `processing_mode: automatic`, `total_amount` e `amount` em texto com 2 casas (conta feita com inteiros, testada para todos os centavos de 0 a R$ 1.000), `external_reference` = id do pedido, `payment_method {id: pix, type: bank_transfer}`, `expiration_time` em duração ISO 8601 (limitada a 30 minutos a 30 dias, como a documentação exige) e `payer.email`. Cabeçalho `X-Idempotency-Key` (hash da chave lógica, 64 caracteres). O aluno recebe só o código PIX Copia e Cola. **Não enviamos CPF nem nome do pagador**: a documentação lida só marca o e-mail como obrigatório e não descreve os outros campos do pagador.
- **Notificação:** a URL do webhook é cadastrada **no painel** (aplicação > Webhooks, modo teste e modo produção, tópico de **Orders**): `<endereço público https da API>/api/v1/webhooks/payments/mercado_pago`. O adaptador não manda URL por cobrança (a documentação lida não descreve esse campo na Orders).
- **Webhook:** a autenticidade é a assinatura HMAC-SHA256 do cabeçalho `x-signature` (`ts=...,v1=...`) sobre o manifesto `id:<data.id da URL, em minúsculas>;request-id:<x-request-id>;ts:<ts>;`, comparada em tempo constante, com o segredo do painel. O `data.id` precisa estar na URL (é o que a assinatura cobre); se o corpo, que não é assinado, contradiz a URL, a notificação é recusada. Assuntos que não são `order` são aceitos e ignorados. O corpo nunca decide: o estado é sempre consultado em `GET /v1/orders/{id}`. Não há verificação de idade do `ts` (repetição de notificação antiga é inofensiva: o estado vem da consulta e o evento é idempotente).
- **Situações:** `processed/accredited` → confirmado (valor = `total_paid_amount`); `processed/partially_refunded` → continua confirmado (o acesso permanece); `processed/refunded` e `refunded` → reembolsado; `created`, `processing` e `action_required` → pendente; `failed` → falhou; `canceled` e `expired` (PIX vencido) → cancelado; **`charged_back` (contestação) → tratado como reembolso, cancelando a matrícula** (decisão do projeto: o dinheiro saiu da conta; a administração pode liberar de novo). Situação desconhecida gera erro, nunca palpite. A data do pagamento usa `last_updated_date` da order (aproximação: a documentação lida não traz a data do pagamento na order).
- **Cancelar:** `POST /v1/orders/{id}/cancel` (só vale para `created` ou `action_required`); se já estiver cancelada ou vencida, vale.
- **Reembolso:** `POST /v1/orders/{id}/refund` sem corpo (reembolso total), só para order `processed` e com valor igual ao do pedido (parcial é recusado). No PIX o reembolso pode ficar "em processamento"; como no Inter, o pedido já é marcado como reembolsado, sem acompanhar a conclusão. A documentação fala em prazo de 180 dias para reembolsar.
- **Privacidade:** erros guardam só código HTTP e código curto do erro, sem o corpo da resposta; o evento gravado não tem dados do pagador.

### Validação com credenciais de teste do Mercado Pago

Passo a passo para quem tem a conta (o assistente não consegue fazer isto):

1. Em mercadopago.com.br/developers, crie a aplicação: solução **Checkout Transparente**, tipo de API **Orders**, logado na conta do CNPJ.
2. Pegue o **Access Token de teste** (Credenciais de teste) e, em Webhooks, a **assinatura secreta**; coloque em `MERCADOPAGO_ACCESS_TOKEN` e `MERCADOPAGO_WEBHOOK_SECRET` no ambiente (não envie esses valores a ninguém).
3. Suba a API num endereço público https e cadastre no painel a URL do webhook acima, com o tópico de Orders.
4. Crie um pedido e gere o PIX; confira se o código Copia e Cola vem na resposta. Pague com o ambiente de teste do Mercado Pago e confira: webhook recebido, pedido `PAID`, matrícula ativa.
5. Teste cancelamento, reembolso e uma notificação repetida. Se algo divergir, **o ajuste é no adaptador**; envie a resposta do Mercado Pago **sem** dados pessoais nem segredos.
6. Itens a conferir com atenção, por não constarem na documentação lida: se `payer` só com e-mail é aceito para PIX; o campo e o formato exatos da data do pagamento na order; o formato do reembolso de PIX; se o `x-request-id` e o id da notificação se repetem nas reentregas; e se existe vencimento na resposta da criação.

## Adaptador do Banco Inter (PIX): sem uso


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

O atendimento do Banco Inter respondeu ao responsável pelo projeto que, **por enquanto, o Inter não disponibiliza a API para clientes MEI**. Portanto o adaptador do Inter (`src/payments/inter/`) **não pode ser usado** com a conta atual: ele fica no código, desativado (só liga com as variáveis `INTER_*`). O gateway escolhido é o **Mercado Pago** (a conta do responsável foi transferida para o CNPJ MEI atual); o Asaas segue como alternativa. **O adaptador do Mercado Pago foi escrito em 2026-12-10 (PIX), após a autorização do responsável; ver acima.**

Taxas citadas em pesquisa (a confirmar no painel do Mercado Pago para a conta, podem mudar e variar para MEI): PIX 0,99%; cartão de crédito de 4,98% (recebimento na hora) a cerca de 2,95% (30 dias); boleto R$ 3,49. Asaas (informação divergente entre fontes): R$ 2,15 por PIX ou boleto; cartão à vista R$ 0,49 + 2,99%.

Negócio: a conta que recebe precisa estar ligada ao **CNPJ ativo** da empresa; o responsável informou ter feito essa troca (a situação da conta no Mercado Pago, verificada e sem restrições, não foi conferida por mim).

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

- Gateway neutro, com adaptador do **Mercado Pago só para PIX, pela API Orders** (o do Inter ficou sem uso porque a API não atende MEI). Cartão exige o formulário seguro do Mercado Pago no site (para dados de cartão não passarem pelo nosso servidor) e fica como etapa seguinte; boleto fica para depois.
- Autenticidade do webhook: assinatura HMAC no Mercado Pago; segredo na URL no Inter.
- Prazo de pedido pendente: 48 h (`ORDER_TTL_HOURS`, de 1 a 720).
- Reembolso apenas total; expiração preguiçosa; pagamento tardio em pedido vencido libera acesso.

## O que não foi verificado

- **Nenhuma chamada real ao Mercado Pago.** Os testes usam um Mercado Pago simulado escrito por mim com base na documentação, então **não provam** que ele responde exatamente assim (ver os itens a conferir na validação acima). A assinatura do webhook foi testada contra a regra documentada, não contra uma notificação real.
- **Nenhuma chamada real ao Inter.** Os testes usam um Inter simulado escrito por mim com as mesmas suposições do adaptador, então **não provam** que o Inter responde assim. Não verificados na documentação oficial (página só em parte legível): nomes exatos dos escopos do token, formato do corpo do token, formato do callback de Pix, códigos HTTP de repetição de `txid` e de devolução, e o comportamento de `EM_PROCESSAMENTO` na devolução. O `FakeGateway` dos testes existe só em `test/`.
- Uma fonte de terceiros afirma que a API do Inter **não vale para conta MEI**: confirme com o Inter se a conta do CNPJ tem acesso à API antes de investir tempo.
- `INTER_CERT_FILE`/`INTER_KEY_FILE` são lidos na subida da API; o transporte mTLS (`node:https`) nunca foi executado. O certificado vale cerca de 1 ano (sandbox: menos); renová-lo é tarefa manual.
- O repositório Prisma (`order-repositories.ts`) não foi executado: as funções SQL que ele chama foram testadas em PostgreSQL real, e um teste confere os nomes e tipos do SQL bruto e dos campos contra o banco e o `schema.prisma`.
- Camada Express (captura do corpo bruto `rawBody` para assinaturas), Argon2, SMTP e Docker não executados.
- Política de reembolso e direito de arrependimento (CDC) são questões jurídicas/comerciais em aberto.
