# Certificados

**Estado (Fase 9):** emissão, PDF com QR Code, validação pública e revogação estão implementados em `apps/backend`. A página `cursos.zinidtech.com.br/validar/CODIGO` (tela) pertence à Fase 10; aqui existe a **API** que a alimenta.

## Condições de emissão (todas obrigatórias, conferidas no servidor)

1. Pagamento confirmado, quando a matrícula veio de compra (pedido `PAID`). Matrícula liberada por administrador (`ADMIN`) não exige pagamento.
2. Matrícula ativa e dentro da validade.
3. Ao menos 80% das aulas **obrigatórias e publicadas** concluídas (aritmética inteira, sem arredondar).
4. Avaliação publicada existente e realizada.
5. Nota 7,0 ou mais (e também não abaixo da nota mínima da própria avaliação).

A conferência é feita em SQL, de forma atômica, com a linha da matrícula travada (`certificate_issue`, migração `20260106000000_certificates`). Duas chamadas simultâneas geram um único certificado. Quando falta algo a API responde **409** com `meta.errors.requirement` = `payment`, `progress` ou `exam`.

## Decisões

- **Data de conclusão** = data de envio da tentativa aprovada (não há coluna nova). A tentativa usada é a de maior nota entre as aprovadas.
- **Um certificado por aluno e curso.** Repetir a emissão devolve o mesmo (200), **mesmo se foi revogado**: não há reemissão automática depois de revogar.
- **Código** `ZT-XXXX-XXXX-XXXX`, alfabeto sem caracteres ambíguos (`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`), 60 bits de `crypto.randomInt`; até 5 tentativas se o código colidir.
- **Fotografia** do nome, título e carga horária no momento da emissão (mudanças posteriores não alteram o certificado). CPF e e-mail nunca entram.
- **Sem eventos `VERIFIED` e sem `REISSUED`:** consultas públicas não gravam nada (evita escrita por qualquer visitante); só `ISSUED` e `REVOKED` ficam em `certificate_events`.
- **Sem tarefa agendada:** nada é emitido automaticamente; o aluno pede a emissão.

## PDF

A4 paisagem, fontes padrão Helvetica (sem arquivos de fonte), QR Code vetorial gerado por código próprio (`qr.ts`, sem dependências). Contém: nome, curso, carga horária, data de conclusão, data de emissão, identificação **ZinidTech Academy**, código único e QR Code que aponta para `{ACADEMY_ORIGIN}/validar/CODIGO`. Datas no fuso America/Sao_Paulo.

Traz o aviso de **curso livre de capacitação, que não equivale a diploma de curso técnico ou de graduação reconhecido pelo MEC**. Não há CNPJ, assinatura nem carimbo: nada da empresa foi inventado; quando houver textos oficiais e assinatura, entram aqui. Certificado revogado não pode ser baixado (409).

## Validação pública

`GET /api/v1/certificates/verify/:code`, sem login. Devolve `authentic`, `status` (`VALID` ou `REVOKED`), código, nome, curso, carga horária, datas e o emissor. **Nunca** devolve CPF, e-mail, id do aluno nem o motivo da revogação. Código inexistente ou malformado dá sempre o mesmo 404 "Certificado inexistente."; o código é aceito em maiúsculas ou minúsculas.

## Revogação

Somente administrador, com motivo (3 a 200 caracteres), registrada em `certificate_events` e em `audit_logs` (`certificates.revoked`). A página pública passa a mostrar `REVOKED`. Não existe "desfazer".

## Rotas

| Rota | Quem | O que faz |
|---|---|---|
| `POST /api/v1/me/certificates` | aluno | Emite (`courseId`); 201 novo, 200 existente, 409 com `requirement` |
| `GET /api/v1/me/certificates`, `/me/certificates/:id` | dono | Lista / detalha |
| `GET /api/v1/me/certificates/:id/pdf` | dono | PDF (anexo `certificado-CODIGO.pdf`) |
| `GET /api/v1/certificates/verify/:code` | público | Validação |
| `GET /api/v1/admin/certificates`, `/:id`, `/:id/pdf` | admin | Lista (filtros `status`, `userId`, `courseId`, `code`) / detalha / PDF |
| `POST /api/v1/admin/certificates/:id/revoke` | admin | Revoga com motivo |

## O que foi verificado

- Regras de emissão e revogação em **PostgreSQL 16 real** (17 testes), incluindo a fronteira de 80%, o piso de 7,0, pagamento, validade, concorrência, e verificações por mutação (alterar cada regra faz um teste falhar).
- QR Code: Reed-Solomon contra o exemplo da norma ISO; matrizes de 6 tamanhos decodificadas com OpenCV; o QR do PDF renderizado foi lido e devolveu a URL correta.
- PDF: `qpdf --check` sem erros, `pdftotext` com acentos corretos, revisão visual do PNG renderizado (nome e título longos quebram dentro da página).
- Rotas, permissões, posse, PDF, validação pública (sem vazamento) e revogação nos testes unitários.

## O que não foi verificado

- O repositório Prisma de certificados (`certificate-repositories.ts`) foi exercitado em 2026-12-11 pela API real (emissão, PDF, validação pública, revogação); o SQL bruto que ele usa é extraído e executado num banco real por `test/db/prisma-raw-sql.test.ts`, mas a camada Prisma em si não.
- Docker e envio de e-mail por provedor real seguem não executados.
- O PDF não foi aberto em leitores de terceiros além de poppler e qpdf.
