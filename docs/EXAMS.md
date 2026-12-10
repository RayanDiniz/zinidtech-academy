# Avaliações (Fase 7)

**Estado:** implementado em `apps/backend`. As regras, a validação, o controle de acesso e as funções SQL (inclusive a correção) são testadas, as funções SQL em PostgreSQL 16 real. **Não foram executados** neste desenvolvimento: o repositório Prisma (`src/infra/prisma/exam-repositories.ts`), a camada Express e o SMTP. Veja [O que não foi verificado](#o-que-não-foi-verificado).

## O que existe e o que não existe

| Existe | Não existe (e por quê) |
|---|---|
| Uma avaliação por curso, com questões de múltipla escolha, peso por questão e alternativas | **Sorteio de um subconjunto do banco de questões**: o schema não tem esse campo e a especificação não o define; cada tentativa usa **todas** as questões da prova |
| Embaralhamento de questões e alternativas por tentativa | Revelar o gabarito ao aluno (decisão abaixo) |
| Correção automática **exclusivamente no servidor**, nota de 0 a 10, aprovação mínima 7,0 (configurável) | Emissão do certificado: Fase 9 (usará uma tentativa aprovada) |
| Limite de tentativas configurável, histórico de tentativas, limite de tempo opcional | Painel de relatórios de notas para o administrador: Fase 10 |
| Regra dos 80%: só faz a prova quem concluiu ≥ 80% das aulas obrigatórias | Matrículas (criação por pagamento ou liberação): Fase 8; os testes criam a matrícula direto no armazenamento de teste |

## Regras de negócio

**Prova.** Uma por curso (índice único). Nasce em rascunho com os padrões: nota mínima **7,00**, **3 tentativas**, sem limite de tempo (`maxAttempts: null` = ilimitado; `timeLimitMinutes: null` = sem limite). Os padrões de 3 tentativas é decisão do projeto; a especificação só diz "configurável".

**Questões.** Enunciado de 3 a 2000 caracteres, peso de 0,01 a 100 (padrão 1, até 2 casas), de **2 a 6 alternativas, exatamente uma correta**, sem alternativas repetidas. Para **publicar**: ao menos uma questão e todas válidas; a resposta de erro aponta o que falta por questão. Voltar a rascunho impede novas tentativas, mas quem já começou pode terminar.

**Trava depois da primeira tentativa.** Com qualquer tentativa feita, questões e alternativas **não mudam** (criar, editar, apagar): o banco impede por gatilho, inclusive contra acesso direto. Também ficam fixos a **nota mínima** e o **tempo limite**. Título, descrição e limite de tentativas continuam editáveis. Motivo: mudar o gabarito ou o prazo distorceria notas já dadas e a ordem embaralhada já servida.

**Quem pode fazer a prova.** Matrícula **ativa e dentro da validade** e ≥ 80% das aulas obrigatórias concluídas, pela mesma função `computeProgress` da Fase 6 (aritmética inteira). Abaixo disso, iniciar devolve 409 com o percentual atual. A regra dos 80% é conferida **ao iniciar** a tentativa (não é reconferida ao responder).

**Tentativas.** Uma em andamento por matrícula e prova (garantido por índice único). Iniciar com uma em andamento **retoma** a mesma (200); uma nova devolve 201. O limite conta tentativas **iniciadas**, inclusive as que estouraram o tempo. Quem já foi aprovado ainda pode tentar de novo enquanto sobrar tentativa (a especificação não proíbe).

**Embaralhamento.** Ordem das questões e das alternativas determinada pelo id da tentativa: **a mesma tentativa sempre mostra a mesma ordem** (recarregar não muda) e tentativas diferentes mostram ordens diferentes. Não é criptográfico, apenas varia a ordem.

**Correção.** Só no banco, ao enviar: `nota = 10 × (soma dos pesos das questões certas) ÷ (soma dos pesos de todas)`, arredondada a 2 casas (metade para cima). Questão sem resposta conta como errada. **Aprovado** quando a nota (já arredondada) é **maior ou igual** à nota mínima da prova. A resposta é gravada no envio sem correção; o cliente nunca informa nota nem acerto. Enviar é **idempotente**.

**Tempo.** Prazo = início + `timeLimitMinutes`. Respostas salvas até o prazo (inclusive) valem; depois dele são recusadas com 409. Uma tentativa vencida é encerrada e corrigida **com o que foi salvo no prazo**, fica `EXPIRED` (com nota e aprovação normais) e **conta como tentativa usada**. Isso acontece na primeira vez que alguém a consulta, tenta responder, envia ou inicia nova tentativa (não há rotina de fundo).

**O que o aluno vê.** Durante a tentativa: questões e alternativas embaralhadas **sem gabarito e sem peso**, as respostas já salvas e o tempo restante. Depois de enviada: nota, aprovação e **número de acertos**, **sem** revelar quais alternativas eram as corretas, para a prova não vazar entre tentativas. A administração vê o gabarito completo.

## Endpoints

Documentados no Swagger (`/api/docs`) e em [`API.md`](API.md#avaliações-fase-7).

## Decisões e limitações conhecidas

- **Decisões minhas, não da especificação** (revise): uma prova por curso; padrão de 3 tentativas; trava do conteúdo e da nota/tempo depois da primeira tentativa; tentativa vencida é corrigida com o salvo e conta como usada; gabarito não é revelado ao aluno; permitir nova tentativa depois de aprovado.
- Sem sorteio de subconjunto do "banco de questões" (veja acima).
- A regra dos 80% não é reconferida ao responder: se a administração despublicar aulas no meio de uma tentativa, ela continua.
- Mudar o limite de tentativas vale também para tentativas já feitas (aumentar dá tentativas novas; reduzir abaixo do já usado bloqueia novas).
- As mudanças administrativas e a ação de auditoria não são transacionais (como na Fase 6).
- Questão sem imagem ou formatação: enunciado e alternativas são texto simples.
- A prova não tem prazo de calendário nem janela de agendamento.

## Como foi testado

- **Banco real (PostgreSQL 16):** `test/db/exams.test.ts` (23 testes): uma prova por curso; criação e substituição atômicas de questão (20 concorrentes sem repetir posição); publicação só com conteúdo válido; trava por gatilho; início/retomada/limite de tentativas (inclusive 10 inícios simultâneos e limite 1 sob concorrência); respostas (troca, alternativa de outra questão, dono, prazo, matrícula suspensa); correção (pesos, arredondamento a 2 casas, fronteira exata da nota mínima, sem resposta, 0 e 10); envio idempotente e concorrente; tentativa vencida.
- **SQL do repositório Prisma:** `test/db/prisma-raw-sql.test.ts` extrai todo o SQL bruto de `exam-repositories.ts` e o executa no PostgreSQL real; confere também modelos e campos contra o `schema.prisma`.
- **Regras e rotas:** `test/unit/exams.test.ts` (31 testes), com armazenamento em memória que reproduz as funções SQL.
- Os testes foram verificados também por mutação: quebrar a regra dos 80%, vazar o gabarito, desligar o embaralhamento, trocar `>=` por `>` na aprovação e remover a checagem de prazo fazem testes falharem.

## O que não foi verificado

- **O repositório Prisma** (`exam-repositories.ts`) nunca passou pelo Prisma Client. O SQL bruto foi conferido no banco real, mas **não** que o Prisma envia `jsonb`, `numeric`, `timestamptz` e `uuid` com os tipos esperados, nem o formato exato dos erros (`P2002`, `P2003`, `P2025`) e da mensagem `exam_locked` como o Prisma os entrega. Risco típico de primeira execução.
- Express, SMTP e Swagger UI (como nas fases anteriores).
- Desempenho com muitas tentativas simultâneas; a correção de uma tentativa lê todas as questões e alternativas da prova.
