# Cursos, módulos, aulas e progresso (Fase 6)

**Estado:** implementado em `apps/backend`. A lógica (regras, validação, cálculo de preço e de progresso, controle de acesso) e as funções SQL são testadas. **Não foram executados** neste desenvolvimento: os repositórios Prisma (`src/infra/prisma/catalog-repositories.ts`), a camada Express e o SMTP. Veja [O que não foi verificado](#o-que-não-foi-verificado).

## O que existe e o que não existe

| Existe | Não existe (e por quê) |
|---|---|
| Cadastro, edição, publicação e arquivamento de cursos | **Matrículas** (criação por pagamento ou liberação administrativa): Fase 8. Sem matrícula ninguém assiste ainda; os testes criam a matrícula direto no armazenamento de teste |
| Categorias (as 7 da especificação já vêm no banco) e instrutores | Vínculo de instrutor com usuário e painel do instrutor: o instrutor é um cadastro de nome, mini currículo e foto |
| Preço, **promoção com janela de datas** e modalidade de acesso (vitalício ou prazo em dias) | Cobrança: Fase 8 |
| Módulos e aulas ordenáveis; aula com descrição, texto, duração, obrigatória ou não, demonstração | **Envio de arquivos** e **hospedagem de vídeo**: nenhum provedor foi escolhido |
| Anexos (PDF e complementares): **só os metadados** e a chave do arquivo | Download de anexos e reprodução de vídeo (dependem dos provedores acima) |
| Imagem de capa como **URL https** | Upload de imagem de capa |
| Progresso por aula, percentual no servidor e a regra dos 80% | A **avaliação final** em si (Fase 7); aqui só se informa `eligibleForExam` |

## Regras de negócio

**Curso.** Nasce em rascunho. O endereço (`slug`) é gerado do título (ou informado), é único e **não muda** depois. Preço sempre em **centavos**. `accessType` é `LIFETIME` (sem prazo) ou `TEMPORARY` (prazo em dias de 1 a 3650: os padrões 30, 90, 180 e 365 ou qualquer valor personalizado). Para **publicar** é preciso ao menos uma aula publicada; **arquivar** tira da vitrine, mas **quem já está matriculado mantém o acesso**. Arquivado pode voltar a rascunho (`unarchive`) ou ser republicado; a data da primeira publicação é preservada. Um curso publicado nunca fica sem aula publicada (despublicar, apagar aula ou apagar módulo é recusado com 409).

**Preço e promoção.** `effectivePrice()` (`src/modules/catalog/pricing.ts`) é a **única fonte do preço cobrado**: a vitrine mostra este valor e o pedido da Fase 8 deve recalculá-lo no servidor com a mesma função, sem confiar no valor enviado pelo navegador. A promoção vale no intervalo **[início, fim)**; o preço promocional precisa ser **menor** que o cheio (o banco também garante). Ordenar a vitrine por `price` usa o preço cheio.

**Aulas.** Tipos `VIDEO`, `TEXT` e `FILE`. Para publicar: vídeo exige `videoRef` (**referência privada** no provedor, **não** uma URL pública: URLs são recusadas), texto exige conteúdo, arquivo exige ao menos um anexo. Aula com progresso de aluno **não pode ser apagada** (nem o módulo que a contém): despublique. O banco garante isso por gatilho, mesmo contra acesso direto.

**Ordem.** A posição é atribuída no banco (`max + 1`, com bloqueio do pai), então criações simultâneas não repetem posição (testado com 20 conexões). Reordenar exige a lista **exata** dos itens existentes.

**Progresso.** Uma linha por matrícula e aula. `PUT /me/lessons/:id/progress` registra início e posição (idempotente), `POST .../complete` conclui (a data da primeira conclusão é mantida) e `DELETE .../complete` reabre. A gravação confere acesso e aula **no mesmo comando SQL** (matrícula do próprio usuário, ativa e dentro da validade, aula publicada daquele curso).

**Percentual e os 80%.** Calculado no servidor (`computeProgress`) sobre as aulas **obrigatórias e publicadas**: `percent = ⌊concluídas × 100 / total⌋` e `eligibleForExam = total > 0 e concluídas × 100 ≥ total × 80`, em aritmética inteira (sem erro de ponto flutuante: 799 de 1000 não libera, 800 libera). Aulas opcionais não contam. Sem nenhuma aula obrigatória publicada, ninguém é elegível. Se o conteúdo mudar (aula nova publicada, aula despublicada), o percentual é recalculado na próxima consulta; a conclusão de aula despublicada deixa de contar.

## Acesso ao conteúdo

- **Visitante:** vitrine e programa do curso (títulos, tipo, duração, se é demonstração), sem conteúdo, vídeo, anexos nem ids internos. Respostas com `Cache-Control: public, max-age=60`.
- **Aluno com matrícula ativa:** conteúdo das aulas publicadas, anexos (nome, tipo, tamanho) e navegação anterior/próxima atravessando módulos. A resposta traz `hasVideo` (existe vídeo), **sem** `videoRef`: a reprodução depende de integrar o provedor privado. Respostas `no-store`.
- **Administração (`ADMIN`, `SUPER_ADMIN`):** tudo, inclusive `videoRef` e `storageKey`. Instrutor ainda **não** gerencia cursos (decisão conservadora; a regra "instrutor edita os próprios cursos" depende de vincular instrutor a usuário).
- Ser administrador **não** dá acesso de aluno às rotas `/me/...`.
- Todas as ações administrativas gravam auditoria sem dados pessoais.

## Endpoints

Documentados no Swagger (`/api/docs`) e em [`API.md`](API.md#cursos-módulos-aulas-e-progresso-fase-6).

## Decisões e limitações conhecidas

- **Sem matrículas**: o progresso só é útil depois da Fase 8 (ou de uma liberação administrativa). Decisão minha, não da especificação; diga se prefere antecipar a liberação administrativa.
- A listagem da vitrine carrega as durações das aulas publicadas para somar totais; para catálogos grandes convém agregar no banco.
- Busca por texto é um `contains` simples (sem índice de texto completo).
- Mudanças administrativas e a ação (auditoria) não são transacionais.
- Criar aula já publicada executa duas instruções (cria e publica); se a segunda falhar, fica um rascunho.
- `enrollments.status = EXPIRED` não é atualizado por nenhuma rotina: o acesso é decidido pela **data de validade**, que é conferida em toda requisição.
- As 7 categorias iniciais foram semeadas na migração com nomes da especificação; os `slug` foram derivados dos nomes por mim.

## Como foi testado

- **Banco real (PostgreSQL 16):** `test/db/catalog.test.ts` (17 testes): categorias iniciais, regras da promoção, conteúdo mínimo para publicar, posição atômica com 20 criações simultâneas, reordenação (inclusive concorrente), proteção contra apagar aula com progresso (inclusive em cascata), `progress_record` (acesso, aula, idempotência, conclusão e reabertura, 10 gravações simultâneas).
- **SQL dos repositórios Prisma:** `test/db/prisma-raw-sql.test.ts` extrai todo o SQL bruto dos repositórios e o executa no PostgreSQL real (nomes de tabelas, colunas, funções e tipos); confere também os modelos e campos usados contra o `schema.prisma`.
- **Regras e rotas:** `test/unit/catalog.test.ts` (22) e `test/unit/learning.test.ts` (15), com repositório em memória que reproduz as regras do banco.

## O que não foi verificado

- **Repositórios Prisma** (`catalog-repositories.ts`) nunca passaram pelo Prisma Client. O SQL bruto foi conferido no banco real, mas **não** que o Prisma envia cada parâmetro com o tipo esperado (`uuid[]`, `inet`, enums), nem os códigos de erro (`P2002`, `P2003`, `P2025`) e a mensagem do gatilho (`lesson_has_progress`) tal como o Prisma os entrega. Risco típico de primeira execução.
- Express, SMTP e Swagger UI (como nas fases anteriores).
- Desempenho com muitos cursos e alunos; reprodução de vídeo e download de anexos (inexistentes).
