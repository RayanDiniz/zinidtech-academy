# Segurança da Academy

**Estado (Fase 12, 2026-12-10):** revisão do código e da configuração de implantação feita por leitura e por testes automatizados. **Não houve teste de invasão, auditoria externa nem execução em servidor real.** Este documento lista o que existe, o que foi corrigido na revisão e o que continua em aberto. O que não está listado como feito não deve ser considerado feito.

## O que a revisão encontrou e corrigiu

| Achado | Correção |
|---|---|
| Atrás de um proxy sem `TRUST_PROXY`, todos os clientes teriam o mesmo IP: limite de requisições e bloqueio de login valeriam para todos juntos | Em produção a API **recusa subir** se `TRUST_PROXY` não for definido explicitamente (inclusive `0`). O compose usa `1` (um proxy: o Caddy) |
| Em produção era possível configurar origens CORS ou `ACADEMY_URL` em `http`, ou ficar sem SMTP (ninguém ativa conta) | Em produção a API recusa origens que não sejam `https` e exige `SMTP_HOST`. Cobertos em `config.test.ts` |
| `robots.txt` não escondia o painel `/admin` | Passou a ter `Disallow: /admin` (robots não é controle de acesso; o painel exige login e papel) |
| Build de produção sem versões fixas de dependências | O build de produção **exige** `package-lock.json` e falha sem ele (o arquivo ainda precisa ser gerado: ver DEPLOYMENT.md, passo 0) |
| Faltavam HSTS e limite de corpo no proxy | `Caddyfile`: HSTS no site e na API; `request_body max_size 1MB` na API |
| Tokens e sessões vencidos acumulavam no banco | `deploy/maintenance.sql` (testado) |

## O que já existia e foi conferido na leitura

- **Cabeçalhos:** `helmet` na API; no site estático, CSP que só permite conexão com a API, `nosniff`, `Referrer-Policy`, `X-Frame-Options: DENY`, `Permissions-Policy` e, pelo Caddy, HSTS.
- **CORS:** lista explícita de origens, sem `*`, sem credenciais por cookie.
- **Swagger** desligado por padrão em produção.
- **Senhas:** Argon2; política de senha; bloqueio por tentativas; resposta idêntica para cadastro de e-mail/CPF já existente (anti-enumeração).
- **Sessões:** access token JWT curto e refresh token opaco com rotação e detecção de reuso (a família inteira é revogada).
- **CPF:** cifrado (AES-256-GCM) e com índice cego (HMAC); nunca em listagens, logs, e-mails nem certificados.
- **Logs:** campos sensíveis são ocultados; há teste que procura segredos nos logs.
- **E-mails:** assuntos fixos (sem injeção de cabeçalho); texto do suporte tem quebras de linha removidas.
- **Pagamentos:** a liberação de curso **nunca** depende do que o navegador diz. O webhook só dispara uma consulta ao Mercado Pago e é essa consulta que decide; a assinatura HMAC é conferida em tempo constante; eventos são idempotentes.
- **Banco:** consultas por Prisma e funções PL/pgSQL parametrizadas (sem montar SQL com texto do usuário); regras de integridade (restrições, gatilho de auditoria) no próprio banco.
- **Container:** a API roda como usuário `node` (sem privilégios de administrador), com limite de memória; banco e API não publicam portas no servidor; só o proxy escuta em 80/443.

## Riscos conhecidos e decisões em aberto

1. **Alertas do `npm audit` (2026-12-11): 4 de severidade alta restantes (todos do `prisma`).** O `zod` foi atualizado de 3.25.76 para 4.6.7 (mensagens de erro em português cobertas por teste novo; `.default` virou `.prefault` na leitura do ambiente). O `nodemailer` foi atualizado de 7.0.13 para 10.6.6 (e `@types/nodemailer` para 8), com teste novo de envio contra um servidor SMTP falso; os avisos dele sumiram. Continua: `prisma` com `@prisma/config`, `deepmerge-ts` e `effect` (correção sugerida: 7.x). Todas as correções são **troca de versão maior**, que pode quebrar o código e exige testes; não foram aplicadas sem autorização. O `package-lock.json` agora existe, então o resultado é reproduzível.
2. **Refresh token no `localStorage`** do navegador: se houver XSS, ele pode ser roubado. É um risco aceito e documentado; a mitigação é a CSP restrita, o escape de todo texto exibido e a rotação com detecção de reuso. A alternativa (cookie `HttpOnly`) muda a arquitetura (CSRF, domínios) e não foi feita.
3. **Limite de requisições em memória:** vale por instância. Com uma única instância (o plano atual) basta; com várias, precisa de um armazenamento compartilhado (por exemplo Redis).
4. **Papel do banco:** a API usa o dono do banco. Um papel de execução com menos privilégios (sem permissão de alterar o esquema) seria melhor; só é recomendação.
5. **Dockerfiles, compose e Caddy nunca foram executados.** Podem ter erros que só aparecem no primeiro build.
6. **Cartão e boleto** não estão implementados: nada a revisar ali ainda.
7. **Chargeback** (contestação de compra) é tratado como estorno e cancela a matrícula; é decisão de projeto, a confirmar com a regra de negócio da empresa.
8. **Sem monitoramento nem alertas** além de uma verificação externa sugerida do `/health`.
9. O adaptador do Banco Inter continua no código, desligado e sem uso; pode ser removido a pedido.

## Como relatar uma falha de segurança

Ainda não há canal público definido. É uma decisão da empresa (por exemplo um e-mail de segurança), a ser registrada aqui quando existir.
