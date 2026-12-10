# Plano de implantação da Academy

**Estado:** plano inicial; será detalhado e validado na fase de segurança e implantação. Nada aqui foi implantado. O site institucional tem plano próprio, no repositório `zinidtech`.

## Pré-requisitos (não assumidos)

- Registro do domínio `zinidtech.com.br` ativo (a Academy usa o subdomínio `cursos`).
- Hospedagem escolhida (VPS, PaaS ou outra), ainda não definida.
- Contas nos serviços externos: gateway de pagamento, e-mail transacional, armazenamento e vídeo.

## DNS (a configurar no provedor do domínio)

| Registro | Nome | Destino |
|---|---|---|
| A/AAAA ou CNAME | `cursos` | Academy |
| A/AAAA ou CNAME | `api` | backend |

Também serão necessários registros de e-mail (SPF, DKIM, DMARC) conforme o provedor escolhido.

## SSL

Certificados TLS válidos para todos os subdomínios (por exemplo, emitidos automaticamente pelo provedor ou via Let's Encrypt), com HTTPS obrigatório e HSTS.

## Ambientes

- **Local:** Docker Compose (PostgreSQL da Academy, Mailpit).
- **Homologação** e **produção:** variáveis de ambiente próprias; segredos fora do repositório.

## Academy (academy-web)

O resultado de `npm run build` é a pasta `apps/academy-web/dist/`, 100% estática; qualquer hospedagem de arquivos estáticos serve. A construção gera `_headers` (cabeçalhos de segurança e CSP) e `_redirects` (reescrita para o aplicativo), usados por hospedagens que os entendem.

- Definir `ACADEMY_URL`, `API_URL` e `CORPORATE_URL` no build de produção. Só com `ACADEMY_URL=https://cursos.zinidtech.com.br` a indexação é liberada.
- Servir `index.html` para qualquer caminho que não seja arquivo (o aplicativo cuida das rotas) e forçar HTTPS.
- A CSP permite conexão apenas com `API_URL`; a API precisa liberar a origem da Academy no CORS.

## Etapas previstas

1. Provisionar banco PostgreSQL gerenciado ou em servidor próprio, com backups.
2. Implantar o backend (container, `apps/backend/Dockerfile`; **ainda não construído nem testado**) e executar as migrações (`prisma migrate deploy`). Em produção: `NODE_ENV=production`, `TRUST_PROXY` conforme os proxies reais, `ACADEMY_URL` em https, SMTP e `SUPPORT_TO` configurados, Swagger desligado (padrão), `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `CPF_ENCRYPTION_KEY` e `CPF_HASH_KEY` próprios do ambiente (gerados novos, guardados em cofre de segredos, com cópia segura da chave de CPF). Sem SMTP configurado, os e-mails de confirmação e de recuperação de senha **não saem** e ninguém consegue ativar a conta.
3. Implantar o `academy-web` como aplicação estática.
4. Configurar DNS, SSL, CORS e variáveis de ambiente. O banco da Academy é separado do banco do site institucional: nunca aponte os dois para o mesmo banco.
5. Configurar webhooks do gateway apontando para a API.
6. Monitoramento, logs e rotina de backup.
