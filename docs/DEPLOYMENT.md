# Implantação da Academy (manual de produção)

**Estado:** os arquivos de implantação estão em `deploy/` e foram revisados e testados **em parte**. O que foi executado de verdade, e o que **nunca** rodou, está na seção "O que foi e o que não foi testado". **Nada foi implantado** e nenhum servidor foi contratado. O site institucional tem plano próprio, no repositório `zinidtech`.

## O que foi e o que não foi testado

| Item | Situação |
|---|---|
| Testes automatizados do backend e do `academy-web` | Rodam com PostgreSQL real (ver ETAPAS.md para a contagem da última execução) |
| `deploy/backup.sh` (dump, verificação, cifragem GPG, retenção, envio externo, falhas) | **Testado** contra PostgreSQL local, com `DUMP_CMD` no lugar do `docker compose exec` |
| `deploy/restore-test.sh` (restaura num banco temporário e confere) | **Testado**: dump íntegro passa; dump truncado falha |
| `deploy/maintenance.sql` (limpeza de tokens e sessões antigos) | **Testado** com dados de exemplo: remove só o vencido há mais de 30 dias, mantém o recente, o válido e a sessão ativa |
| `deploy/headers-to-caddy.mjs` | Testado (`npm run deploy:test`) |
| `deploy/docker-compose.prod.yml` | Só a sintaxe: `docker compose --env-file .env config` validou. **Nunca subiu** (sem Docker em execução aqui) |
| `apps/backend/Dockerfile` e `deploy/Dockerfile.proxy` | **Nunca foram construídos** |
| Caddy (TLS, cabeçalhos, proxy reverso) | **Nunca rodou** |
| Express, Prisma e Argon2 em execução real, envio por SMTP | **Nunca rodaram neste ambiente** |
| Chamadas reais ao Mercado Pago | **Nunca feitas** |
| `package-lock.json` | **Gerado em 2026-12-11** num diretório limpo (`npm install`, 135 pacotes) e versionado |
| `npm audit` | Rodado em 2026-12-11: 6 alertas altos, todos em dependências diretas ou do Prisma, cuja correção exige troca de versão maior (ver SECURITY.md). **Não corrigidos** |
| Prisma (`validate`, `generate`, `migrate deploy`), Argon2, Express reais | **Rodaram em 2026-12-11** contra PostgreSQL 16 local: esquema válido, as 17 migrações aplicadas, `create-admin.ts` criou um SUPER_ADMIN com senha Argon2id, a API subiu e `/health` e login (certo e errado) responderam como esperado. Diferença conhecida: as 40 chaves estrangeiras das migrações usam `ON UPDATE NO ACTION` e o Prisma assume `ON UPDATE CASCADE`; sem efeito prático, pois os ids nunca mudam |

Por isso, o primeiro `docker compose build` provavelmente revelará algum ajuste. Trate a primeira subida como um teste, antes de colocar clientes.

## Pré-requisitos

- Domínio `zinidtech.com.br` com acesso ao DNS.
- VPS Linux (Ubuntu LTS ou Debian) com Docker e o plugin Compose. Escolha, dimensionamento e custos: seção "Hospedagem escolhida e dimensionamento", mais abaixo.
- Conta de e-mail transacional (SMTP): **sem ele ninguém ativa a conta nem recupera a senha**; a API recusa subir em produção sem `SMTP_HOST`.
- Conta no Mercado Pago com a aplicação "ZinidTech Academy" (API de Orders), começando pelas credenciais de teste.
- Um lugar fora do servidor para as cópias de backup (bucket, outro servidor, etc.).

## Passo 0: `package-lock.json` e alertas de dependências

O `package-lock.json` já está versionado. O build de produção **exige** o arquivo (sem ele o `docker compose build` falha de propósito). Ao mudar dependências, rode `npm install` e commite o lock de novo.

```bash
npm install                 # na raiz do repositório, com rede
git add package-lock.json
git commit -m "Adiciona package-lock.json"
git push
npm audit                   # revise os alertas e decida o que atualizar
```

## Passo 1: preparar o servidor

Faça com o usuário `root` apenas o necessário; depois use um usuário comum com `sudo`.

1. Crie o usuário e **entre só por chave SSH**: em `/etc/ssh/sshd_config.d/` defina `PasswordAuthentication no` e `PermitRootLogin no`, e reinicie o `sshd`. Teste a nova sessão antes de fechar a antiga.
2. Firewall: liberar somente `22`, `80`, `443/tcp` e `443/udp`. Exemplo: `ufw default deny incoming && ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 443/udp && ufw enable`. Aviso: o Docker **ignora** o `ufw` ao publicar portas; por isso o compose publica portas apenas no proxy (80/443) e nunca no banco nem na API.
3. `fail2ban` para o SSH e atualizações automáticas de segurança (`unattended-upgrades`).
4. Instale o Docker Engine e o plugin Compose a partir do repositório oficial do Docker.
5. Confirme com o provedor: o servidor está no Brasil? O backup do provedor está incluído? Ele **não substitui** o backup deste manual (passo 6).

## Passo 2: DNS

| Registro | Nome | Destino |
|---|---|---|
| A (e AAAA, se houver IPv6) | `cursos` | IP do servidor |
| A (e AAAA) | `api` | IP do servidor |

Configure também SPF, DKIM e DMARC conforme o provedor de e-mail. O certificado TLS é emitido pelo Caddy sozinho (Let's Encrypt) quando o DNS já aponta para o servidor e as portas 80 e 443 estão abertas.

## Passo 3: código e variáveis

```bash
git clone https://github.com/RayanDiniz/zinidtech-academy.git
cd zinidtech-academy
cp deploy/env.production.example .env
chmod 600 .env
```

Preencha o `.env` **no próprio servidor** (nunca no chat, nunca no Git). Gere cada segredo lá:

```bash
openssl rand -hex 24   # POSTGRES_PASSWORD (hexadecimal: não quebra a URL de conexão)
openssl rand -hex 48   # JWT_ACCESS_SECRET, outra vez para JWT_REFRESH_SECRET, CPF_HASH_KEY
```

`CPF_ENCRYPTION_KEY` tem formato próprio: use o comando indicado em `.env.example`. **Guarde uma cópia da `CPF_ENCRYPTION_KEY` e das demais chaves num cofre de senhas, fora do servidor.** Sem a chave de CPF, os CPFs já gravados **não podem ser lidos**, e o backup do banco sozinho não basta.

Pontos que a API confere ao subir em produção (e recusa se estiverem errados): `ACADEMY_URL` e todas as `CORS_ALLOWED_ORIGINS` em `https`; `TRUST_PROXY` definido explicitamente (aqui, `1`, pois a API fica atrás do Caddy; se ficar `0` ou vazio por engano, todos os clientes aparecem com o mesmo IP e o limite de tentativas de login passa a valer para todo mundo junto); SMTP configurado.

Mercado Pago: comece com o Access Token e o segredo do webhook **de teste** (`MERCADOPAGO_ACCESS_TOKEN`, `MERCADOPAGO_WEBHOOK_SECRET`). Troque pelos de produção só depois do teste completo (ver PAYMENTS.md).

## Passo 4: construir e subir

**Sempre** passe `--env-file .env`: o Compose procura o `.env` na pasta do arquivo compose (`deploy/`) e não na raiz.

```bash
docker compose -f deploy/docker-compose.prod.yml --env-file .env config > /dev/null   # confere a sintaxe e as variáveis obrigatórias
docker compose -f deploy/docker-compose.prod.yml --env-file .env build
docker compose -f deploy/docker-compose.prod.yml --env-file .env up -d
docker compose -f deploy/docker-compose.prod.yml --env-file .env ps
docker compose -f deploy/docker-compose.prod.yml --env-file .env logs --tail=100 api
```

A ordem é: banco saudável, depois `migrate` (aplica as migrações e termina), depois a API, depois o proxy. Se a API recusar subir, o log diz qual variável está errada.

Verificações: `https://api.zinidtech.com.br/api/v1/health` responde; `https://cursos.zinidtech.com.br` abre; `curl -sI https://cursos.zinidtech.com.br` mostra `Strict-Transport-Security` e `Content-Security-Policy`.

## Passo 5: primeiro administrador

A senha vai por variável (não por argumento), digitada sem eco:

```bash
read -r -p "Nome: " ADMIN_NAME; read -r -p "E-mail: " ADMIN_EMAIL; read -r -s -p "Senha: " ADMIN_PASSWORD; echo
docker compose -f deploy/docker-compose.prod.yml --env-file .env exec \
  -e ADMIN_NAME="$ADMIN_NAME" -e ADMIN_EMAIL="$ADMIN_EMAIL" -e ADMIN_PASSWORD="$ADMIN_PASSWORD" \
  api node apps/backend/scripts/create-admin.ts
unset ADMIN_NAME ADMIN_EMAIL ADMIN_PASSWORD
```

O `create-admin.ts` também nunca foi executado contra um PostgreSQL real via Prisma; se falhar, relate o erro. O painel fica em `https://cursos.zinidtech.com.br/admin`.

## Passo 6: backup, teste de restauração e manutenção

Backup diário (como o usuário que roda o Docker), com cifragem e envio para fora:

```bash
sudo mkdir -p /var/backups/zinidtech-academy && sudo chown "$USER" /var/backups/zinidtech-academy
gpg --import chave-publica-de-backup.asc          # a chave PRIVADA fica fora do servidor
crontab -e
# 15 3 * * *  cd /caminho/zinidtech-academy && GPG_RECIPIENT=backup@zinidtech.com.br OFFSITE_CMD='rclone copy "$1" remoto:zinidtech-backups/' deploy/backup.sh >> /var/log/zinidtech-backup.log 2>&1
# 40 3 * * *  cd /caminho/zinidtech-academy && docker compose -f deploy/docker-compose.prod.yml --env-file .env exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < deploy/maintenance.sql >> /var/log/zinidtech-manutencao.log 2>&1
```

- `backup.sh` confere o dump com `pg_restore --list` e **falha de forma visível** se o dump sair vazio, ilegível ou se o envio para fora falhar. Mantém os últimos `RETENTION_DAYS` dias (padrão 14) no servidor. A rotação de cópias no destino externo é com você.
- `maintenance.sql` apaga tokens de e-mail/senha usados ou vencidos há mais de 30 dias e sessões vencidas ou revogadas há mais de 30 dias. **Não toca** na auditoria nem em pedidos.
- **Teste de restauração** (todo mês e depois de mudanças grandes): decifre um backup e rode `deploy/restore-test.sh arquivo.dump`. O script usa os clientes `psql`/`pg_restore` do servidor ou do seu computador (instale `postgresql-client`) apontando para um PostgreSQL de teste via `PGHOST`, `PGUSER`, `PGPASSWORD`. **Nunca aponte para o banco de produção**; o script cria e apaga um banco próprio. Um backup que nunca foi restaurado não é backup.
- Monitoramento mínimo: um serviço externo de verificação (ex.: UptimeRobot) em `https://api.zinidtech.com.br/api/v1/health`, e olhar o `df -h` e o log de backup de vez em quando. Alertas mais completos são decisão futura.

## Passo 7: Mercado Pago

1. No painel do Mercado Pago (aplicação "ZinidTech Academy", API de Orders), em Webhooks, cadastre a URL `https://api.zinidtech.com.br/api/v1/webhooks/payments/mercado_pago` com o tópico "Orders".
2. Copie o segredo do webhook **você mesmo** para `MERCADOPAGO_WEBHOOK_SECRET` no `.env` do servidor e reinicie a API (`up -d api`).
3. Faça uma compra de teste ponta a ponta antes de usar credenciais de produção (PAYMENTS.md, seção "Validação com credenciais de teste do Mercado Pago").
4. Só PIX está implementado. Cartão e boleto **não** estão disponíveis.

## Atualizar e voltar atrás

```bash
git pull
docker compose -f deploy/docker-compose.prod.yml --env-file .env build
deploy/backup.sh                       # backup ANTES de migrar
docker compose -f deploy/docker-compose.prod.yml --env-file .env up -d
```

Voltar atrás: `git checkout <commit anterior>`, `build` e `up -d`. Migrações **não são desfeitas** automaticamente; se uma migração nova quebrar os dados, restaure o backup feito antes da atualização.

## Lista antes de abrir ao público

- [ ] `npm audit` revisado e a decisão sobre os alertas tomada (SECURITY.md).
- [ ] Subida completa testada (`ps` tudo saudável, health ok, certificados válidos, cabeçalhos presentes).
- [ ] SMTP real testado: cadastro, confirmação de e-mail e recuperação de senha chegam.
- [ ] Administrador criado; senha forte guardada no cofre.
- [ ] Backup rodou, foi cifrado, chegou ao destino externo **e foi restaurado com sucesso** pelo menos uma vez.
- [ ] Chaves (`CPF_ENCRYPTION_KEY` etc.) guardadas em cofre fora do servidor.
- [ ] Compra de teste no Mercado Pago concluída; matrícula liberada **pelo webhook**, não pela tela.
- [ ] Texto da política de privacidade e dos termos definidos pela empresa e publicados (ver LGPD.md); `PRIVACY_POLICY_VERSION` atualizada.
- [ ] Firewall, SSH só por chave, atualizações automáticas ativas.
- [ ] Credenciais de produção do Mercado Pago só depois de tudo acima.
- [ ] Indexação: só liberada quando `ACADEMY_URL` é o endereço oficial; confira o `robots.txt`.

## Ambientes

- **Local:** Docker Compose de desenvolvimento (PostgreSQL da Academy, Mailpit); ver INSTALLATION.md.
- **Produção:** `deploy/docker-compose.prod.yml`, variáveis só no `.env` do servidor. O banco da Academy é separado do banco do site institucional: nunca aponte os dois para o mesmo banco.

## O que cada arquivo de `deploy/` faz

| Arquivo | Função |
|---|---|
| `docker-compose.prod.yml` | Banco (sem porta publicada), migração, API (limite de 1 GB de memória), proxy; rede interna; rotação de logs |
| `Dockerfile.proxy` | Gera o site estático e o configura no Caddy |
| `Caddyfile` | TLS automático, HSTS, cabeçalhos da Academy, `reverse_proxy` da API, limite de corpo de 1 MB |
| `headers-to-caddy.mjs` | Converte os cabeçalhos gerados no build (`_headers`) para o formato do Caddy |
| `backup.sh`, `restore-test.sh`, `maintenance.sql` | Backup, teste de restauração, limpeza |
| `env.production.example` | Modelo do `.env` de produção (sem segredos) |

## Hospedagem escolhida e dimensionamento (decisão de 2026-12-10)

**Decisão do responsável:** VPS, com tudo em containers Docker, para abrigar a Academy, o site institucional e, depois, outras plataformas (por exemplo o ZinidTech ISP). **Ainda não há servidor contratado**: quem contrata e coloca no ar é o responsável; este repositório só prepara a configuração. A Fase 12 (segurança, testes e implantação) está **em parte** concluída: os arquivos de `deploy/` existem, mas nada rodou em servidor real.

### Arquitetura no servidor

- Um proxy reverso na frente (por exemplo Caddy ou Nginx, com certificado TLS automático) encaminha cada domínio ao container certo: `cursos.` e `api.` para a Academy, o domínio principal para o site institucional.
- **Um banco PostgreSQL por sistema** (já decidido: a Academy e o institucional não compartilham banco, usuário nem segredos). Pode ser uma instância de PostgreSQL com bancos e usuários separados, ou uma instância por sistema (mais isolamento, mais memória).
- Os bancos **não** expõem porta para a internet; só os containers da rede interna falam com eles.
- Segredos (tokens, chaves de CPF, JWT, Mercado Pago) em variáveis de ambiente no servidor, fora do repositório.
- Backup automático dos bancos com cópia **fora do servidor** (mais a chave de cifragem de CPF guardada à parte; sem ela os CPFs não são legíveis).

### Dimensionamento (estimativa, não medição)

| Cenário | vCPU | Memória | Disco |
|---|---|---|---|
| Começo: Academy (API e banco) + site institucional (API e banco) | 2 | 4 GB | 80 GB |
| Com outras plataformas (ZinidTech ISP e outras) | 4 | 8 GB | 100 a 160 GB |

- Premissas: cada API com banco consome de algumas centenas de MB a pouco mais de 1 GB; as telas são arquivos estáticos e pesam pouco. **Nenhum teste de carga foi feito**; revise depois de medir o uso real.
- Sistema operacional: Ubuntu LTS. Datacenter no Brasil (menor latência). Plano com SLA e backup do provedor, além do backup próprio.
- **Risco de concentração:** tudo no mesmo servidor significa que, se ele cair, tudo cai. Recomendação: começar só com Academy e institucional e migrar as outras plataformas depois, quando houver monitoramento e backup comprovados (restauração testada, não só o backup feito).

### Custos (referência de pesquisa, confirmar na página de cada provedor antes de contratar)

Valores citados em pesquisa em 2026-12-10, muitos de promoção e sujeitos a renovação mais cara: VPS Linux na Locaweb a partir de R$ 15,90 por mês (entrada; planos de 4 GB custam mais); Hostinger de R$ 29,99 a R$ 119,99 por mês em contrato de 24 meses, com renovação possivelmente bem acima do preço promocional. Alternativas gerenciadas, em dólar: cerca de US$ 13 por mês para API com banco no Render e cerca de US$ 7,69 por mês no Fly.io (máquina de 512 MB com PostgreSQL de desenvolvimento), subindo bastante com mais memória. Nada disso foi contratado nem validado.
