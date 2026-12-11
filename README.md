# ZinidTech Academy

Plataforma de cursos da **ZinidTech**: aplicação do aluno, painel administrativo e a API com o banco de dados da Academy.

Este repositório é **só da Academy**. A estratégia, a documentação geral, a marca e o site institucional da ZinidTech ficam no repositório `zinidtech`, com API e banco próprios (ver [`docs/SEPARACAO.md`](docs/SEPARACAO.md)).

> **Status:** etapas 1 a 11 entregues, quase todas **em parte**, mais a separação e o suporte ao aluno. O banco de dados e o núcleo da API são testados (PostgreSQL 16 real); a camada Express, o Prisma Client, o SMTP, o Argon2 e o Docker **ainda não foram executados**, e o adaptador do Mercado Pago (PIX) nunca foi executado contra o Mercado Pago. Detalhes em [`docs/ETAPAS.md`](docs/ETAPAS.md).

## Componentes

| Componente | Caminho | Domínio planejado |
|---|---|---|
| API REST e banco | `apps/backend` | cursos.zinidtech.com.br/api |
| Aplicação do aluno e painel administrativo (`/admin`) | `apps/academy-web` | cursos.zinidtech.com.br |
| Design tokens | `packages/ui` | n/a |

Os domínios são planejados; este repositório não assume que estejam registrados (ver [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md)).

## Documentação

- [Etapas feitas (histórico)](docs/ETAPAS.md) e [Roadmap](docs/DEVELOPMENT-ROADMAP.md)
- [Separação dos repositórios](docs/SEPARACAO.md)
- [Arquitetura](docs/ARCHITECTURE.md)
- [Banco de dados](docs/DATABASE.md)
- [API](docs/API.md)
- [Autenticação e proteção de dados](docs/AUTHENTICATION.md)
- [Cursos, aulas e progresso](docs/COURSES.md)
- [Avaliações](docs/EXAMS.md)
- [Pagamentos](docs/PAYMENTS.md)
- [Certificados](docs/CERTIFICATES.md)
- [Aplicação do aluno](docs/ACADEMY-WEB.md)
- [Painel administrativo](docs/ADMIN.md)
- [Suporte ao aluno](docs/SUPPORT.md)
- [Instalação](docs/INSTALLATION.md) e [Implantação](docs/DEPLOYMENT.md)
- [Segurança](docs/SECURITY.md) e [LGPD](docs/LGPD.md)

## Início rápido (infraestrutura local)

```bash
cp .env.example .env      # ajuste as senhas locais
docker compose up -d      # PostgreSQL e Mailpit
```

Detalhes em [docs/INSTALLATION.md](docs/INSTALLATION.md).

## Segurança

Nunca versione `.env` ou credenciais. Apenas `.env.example`, com valores fictícios, faz parte do repositório.
