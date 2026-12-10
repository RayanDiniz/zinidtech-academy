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

## Hospedagem escolhida e dimensionamento (decisão de 2026-12-10)

**Decisão do responsável:** VPS, com tudo em containers Docker, para abrigar a Academy, o site institucional e, depois, outras plataformas (por exemplo o ZinidTech ISP). **Ainda não há servidor contratado**: quem contrata e coloca no ar é o responsável; este repositório só prepara a configuração. A Fase 12 (segurança, testes e implantação) **não foi iniciada**.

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

### O que a Fase 12 ainda precisa definir
Provedor e plano concretos; `Dockerfile` da API e do site e `docker-compose` de produção (o `Dockerfile` da API ainda nunca foi construído); proxy e TLS; rotina de backup e teste de restauração; monitoramento e alertas; firewall e acesso por chave SSH; política de atualização do sistema; revisão de segurança (Helmet, CORS, limites, LGPD) e a investigação dos alertas de dependências.

## Etapas previstas

1. Provisionar banco PostgreSQL gerenciado ou em servidor próprio, com backups.
2. Implantar o backend (container, `apps/backend/Dockerfile`; **ainda não construído nem testado**) e executar as migrações (`prisma migrate deploy`). Em produção: `NODE_ENV=production`, `TRUST_PROXY` conforme os proxies reais, `ACADEMY_URL` em https, SMTP e `SUPPORT_TO` configurados, Swagger desligado (padrão), `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `CPF_ENCRYPTION_KEY` e `CPF_HASH_KEY` próprios do ambiente (gerados novos, guardados em cofre de segredos, com cópia segura da chave de CPF). Sem SMTP configurado, os e-mails de confirmação e de recuperação de senha **não saem** e ninguém consegue ativar a conta.
3. Implantar o `academy-web` como aplicação estática.
4. Configurar DNS, SSL, CORS e variáveis de ambiente. O banco da Academy é separado do banco do site institucional: nunca aponte os dois para o mesmo banco.
5. Configurar webhooks do gateway apontando para a API.
6. Monitoramento, logs e rotina de backup.
