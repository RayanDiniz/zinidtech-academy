# Suporte ao aluno

Canal para o aluno falar com a equipe pela própria Academy. Substitui, para quem já tem conta, o formulário de contato do site institucional (que agora é outro sistema).

## O que existe

- O aluno logado abre um **pedido** com categoria, assunto e mensagem, acompanha a situação e responde. Telas: `/painel/suporte` e `/painel/suporte/:id`.
- A equipe (`ADMIN` ou `SUPER_ADMIN`) vê todos os pedidos em `/admin/suporte`, filtra por situação e categoria, responde, encerra e reabre. O painel mostra quantos aguardam a equipe.
- Categorias: pré-venda, pagamento e acesso, certificado, privacidade, outro.
- Situações: `OPEN` (aguarda a equipe), `ANSWERED` (respondido), `CLOSED` (encerrado).

## Regras

- Resposta da equipe → `ANSWERED`. Mensagem do aluno → `OPEN`.
- Pedido encerrado não recebe mensagens (409) até a equipe reabrir.
- Cada aluno pode ter até 5 pedidos em aberto (acima disso, 409).
- O aluno só enxerga os próprios pedidos; o de outro aluno responde 404. Não-administrador não acessa as rotas da equipe.
- Limite de tentativas por IP nas rotas de abrir e responder (429).
- Texto: assunto de 3 a 120 caracteres, mensagem de 2 a 4000; todo texto é escapado nas telas.
- A abertura e a resposta do aluno geram um e-mail para `SUPPORT_TO` com **só** categoria, assunto e link do painel: nunca o texto da mensagem nem os dados do aluno.
- Auditoria: `support.ticket_opened`, `support.ticket_replied`, `support.ticket_status_changed`, sem o texto.
- As operações críticas (abrir com limite, gravar mensagem e mudar situação) são funções SQL atômicas (migração `20260108000000_support`).

## Honestidade sobre os limites

- **O aluno não recebe e-mail** quando a equipe responde: ele precisa abrir a Academy. A tela diz isso.
- **Não há chatbot.** Está registrado só como etapa opcional futura: um assistente de perguntas frequentes com respostas escritas por você, sem IA e sem custo. Um chatbot com IA só se você escolher um provedor, com a chave em variável de ambiente.
- Não há anexos nos pedidos, nem avaliação do atendimento, nem prazo (SLA) automático.

## O que foi testado

- Regras e rotas com repositório em memória (`test/unit/support.test.ts`).
- SQL em PostgreSQL 16 real (`test/db/support.test.ts`), incluindo limite de pedidos e envio simultâneo.
- Telas e ações da Academy (`test/support.test.ts` e `test/admin.test.ts`).
- Chrome real contra o núcleo HTTP com repositórios em memória: 22 de 22 verificações (fluxo completo do aluno e da equipe, aluno bloqueado no admin, HTML escapado, celular de 390 px sem rolagem horizontal). Esse teste **não está no repositório**.
- **Não verificado:** o repositório Prisma do suporte (`support-repositories.ts`), a camada Express e o SMTP; só o SQL bruto foi conferido no PostgreSQL.
