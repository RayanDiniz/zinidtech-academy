# Roadmap da Academy

Cada etapa só começa após autorização explícita. O detalhe do que cada uma entregou está em [`ETAPAS.md`](ETAPAS.md).

| Etapa | Entrega | Status |
|---|---|---|
| 1 | Arquitetura e estrutura | Concluída |
| 2 | Identidade visual | Concluída |
| 4 | Backend e banco de dados | Em parte: banco, núcleo, Express e Prisma 7 executados e testados; Docker e e-mail real não |
| 5 | Autenticação e usuários | Em parte: Argon2, Prisma e Express executados; e-mail só com servidor falso; sem texto de política de privacidade |
| 6 | Cursos e progresso | Em parte: sem vídeo nem arquivos |
| 7 | Avaliações | Em parte: executada pela API real (prova, nota, tentativas) |
| 8 | Pagamentos e matrículas | Em parte: Mercado Pago PIX escrito e testado só com simulação (nunca executado contra o Mercado Pago); Inter sem uso; sem boleto nem cartão |
| 9 | Certificados | Em parte: sem textos oficiais, assinatura nem carimbo |
| 10 | Frontend da Academy | Em parte: sem vídeo e anexos; só Chrome; testada contra a API real em Chrome (2026-12-11) |
| 11 | Painel administrativo | Em parte: executado pela API real; reembolso real não validado |
| Separação + suporte | Repositório próprio, API e banco só da Academy, suporte ao aluno | Concluída; testada com a API real; sem e-mail real |
| 12 | Segurança, testes e implantação | Em parte: revisão de segurança, dependências atualizadas (`npm audit` com 0 alertas), `deploy/` (compose, proxy, backup, restauração e manutenção testados contra PostgreSQL), manual, SECURITY.md e LGPD.md. Docker, Caddy e e-mail nunca rodaram; sem texto de política de privacidade; sem exportação/exclusão de dados do titular |

(A etapa 3, site institucional, pertence ao repositório `zinidtech`.)

## Convenção de commits

`feat(academy)`, `feat(auth)`, `feat(courses)`, `feat(payments)`, `feat(certificates)`, `feat(support)`, além de `docs`, `chore`, `fix` e `test`.
