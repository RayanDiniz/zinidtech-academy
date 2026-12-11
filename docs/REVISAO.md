# Revisão geral da Academy (2026-12-11)

Revisão feita depois da Fase 12, com a API real (Express, Prisma 7, Argon2) contra PostgreSQL 16 local e a Academy em Chrome real. Não é auditoria externa. Ao fim, o que está feito, o que está feito **em parte**, o que não existe e o que nunca rodou.

## O que foi conferido nesta revisão

| Verificação | Resultado |
|---|---|
| Testes do backend (PostgreSQL real) | 557 de 557 |
| Testes da Academy (site) | 189 de 189 |
| Testes do conversor de cabeçalhos do Caddy | 2 de 2 |
| Verificação de tipos (backend e site) | sem erros |
| `npm audit` | 0 alertas |
| Fluxo completo pela API real: catálogo, curso, módulos, aulas, prova, pedido, cancelamento, matrícula, progresso, nota, certificado (PDF, validação pública, revogação), suporte, painel | 41 de 41 |
| Academy em Chrome real contra a API real (início, catálogo, curso, painel do aluno, certificados, pedidos, suporte, perfil com CPF mascarado, sair, painel administrativo, permissão do aluno, celular de 375 px, console sem erros) | 17 de 17 (uma verificação falhou de forma intermitente por tempo de espera do próprio teste; a página aparece em cerca de 90 ms) |
| Backup, restauração e limpeza de sessões | testados com PostgreSQL local |

Esses dois roteiros (API e Chrome) foram scripts de uso único e **não estão versionados**. Os 557 testes automatizados continuam sendo a rede de segurança do repositório.

## Etapa por etapa

| Etapa | Situação real |
|---|---|
| 1 Arquitetura | Concluída |
| 2 Identidade visual | Concluída |
| 4 Backend e banco | Funciona (8 migrações aplicadas, Prisma 7). Falta Docker nunca construído |
| 5 Autenticação | Funciona (cadastro, login, sessões, CPF cifrado). Faltam: texto da política de privacidade, captcha, dois fatores, e-mail real testado |
| 6 Cursos e progresso | Funciona para aulas de **texto**. Faltam vídeo e anexos de arquivo |
| 7 Avaliações | Funciona (tentativas, nota, prazo, gabarito oculto) |
| 8 Pagamentos e matrículas | Pedido, cancelamento, matrícula e webhook funcionam com gateway simulado. **PIX no Mercado Pago nunca foi chamado de verdade.** Cartão e boleto não existem |
| 9 Certificados | Funciona (PDF, QR, validação, revogação). Faltam os textos oficiais, assinatura e carimbo da empresa (não inventados) |
| 10 Site da Academy | Funciona em Chrome com a API real. Sem vídeo e anexos; só Chrome foi testado |
| 11 Painel administrativo | Funciona (painel, pedidos, cursos, alunos, auditoria). Reembolso só registra no sistema, não devolve dinheiro |
| Separação e suporte ao aluno | Concluída; o aluno não recebe e-mail de resposta (decisão), só vê no site |
| 12 Segurança e implantação | Em parte: revisão, configuração rígida de produção, dependências em dia, arquivos de implantação, backup testado, manual, LGPD e segurança documentados. Imagens Docker e Caddy nunca rodaram |

## O que ficou para trás

**Funcional (não existe):**
1. Vídeo das aulas e anexos de arquivo (a tela avisa que o vídeo não está disponível).
2. Pagamento por cartão (exige o formulário seguro do Mercado Pago no site) e por boleto.
3. Exportação e exclusão de dados do titular (LGPD), e correção de e-mail ou CPF pelo próprio aluno.
4. Captcha no cadastro e autenticação em dois fatores.
5. Chatbot de perguntas frequentes (opcional, nunca iniciado).

**Depende de você ou da empresa:**
6. Texto da política de privacidade e dos termos de uso (e a variável `PRIVACY_POLICY_VERSION`).
7. Textos oficiais, assinatura e carimbo do certificado.
8. Prazos de guarda de dados, encarregado (DPO) e canal do titular.
9. Contratar a VPS, apontar o DNS, confirmar backup e datacenter no Brasil, provedor de e-mail (SMTP).
10. Credenciais do Mercado Pago (teste, depois produção) e cadastro do webhook em `cursos.zinidtech.com.br/api/...`.

**Nunca executado:**
11. Construção das imagens Docker, subida do compose de produção, Caddy (TLS, rotas `/api`), o Caddyfile novo.
12. Envio de e-mail por um provedor real (só servidor SMTP falso).
13. Qualquer chamada ao Mercado Pago real (PIX, consulta, webhook assinado, cancelamento, reembolso).
14. Restauração de backup em servidor de produção; cron de backup e de manutenção.

**Qualidade e manutenção:**
15. **Não há integração contínua** (nenhum workflow no GitHub): os testes só rodam quando alguém os executa. Fácil de adicionar.
16. O fluxo completo pela API e o roteiro de Chrome não são testes versionados.
17. Teste automatizado de responsividade não existe; só uma verificação de largura em 375 px nesta revisão.
18. O adaptador do Banco Inter segue no código, desligado e sem uso (a API dele não atende MEI): pode ser removido.
19. Sem monitoramento nem alertas (só a sugestão de verificação externa do `/health`).
20. Riscos aceitos e documentados em `SECURITY.md`: refresh token no `localStorage`, limite de requisições em memória (uma instância), API usando o dono do banco, chargeback tratado como estorno.
21. As 40 chaves estrangeiras das migrações diferem do Prisma só em `ON UPDATE` (sem efeito prático).

**Fora deste repositório:**
22. O repositório `zinidtech` ainda guarda o código antigo da Academy; a limpeza e a nova API institucional (Etapa 2) estão em outra conversa. O ZinidTech ISP é um projeto à parte.

## Inconsistências encontradas e corrigidas hoje

Vários documentos (README, INSTALLATION, API, ADMIN, DATABASE, CERTIFICATES, AUTHENTICATION, README do backend, roadmap, cabeçalho do `schema.prisma` e do `create-admin.ts`) ainda diziam que Express, Prisma, Argon2 e `prisma validate`/`migrate` "não foram executados", embora tenham sido executados em 2026-12-11. Foram corrigidos, mantendo como não executados só o que realmente não rodou.

## Ordem sugerida para o que falta

1. Antes de abrir: itens 6, 7, 9 e 10, mais o primeiro build no servidor (item 11) e o teste real do PIX com credenciais de teste (13).
2. Logo depois: integração contínua (15), exportação e exclusão LGPD (3).
3. Quando houver demanda: cartão (2), vídeo e anexos (1), captcha (4).
