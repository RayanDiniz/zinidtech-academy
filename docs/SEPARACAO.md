# Separação em dois sistemas

Em 2026-12-10 o projeto, que era um único repositório (`zinidtech`, com site institucional, Academy e uma API compartilhada), foi dividido em dois sistemas independentes.

## O que ficou onde

| Repositório | Conteúdo |
|---|---|
| `zinidtech-academy` (este) | A Academy completa: aplicação do aluno, painel administrativo, API e banco **só da Academy**, e a documentação da Academy por etapas |
| `zinidtech` | Estratégia, documentação, marca e site institucional. Uma API e um banco **novos e só institucionais** (formulário de contato, serviços, conteúdo, decisões de marketing, configurações), com painel simples, estão planejados (Etapa 2) e **ainda não existem** |

## O que a API compartilhava antes

Uma API e um banco únicos. O lado institucional usava `company_services`, `company_settings` e `contact_messages` (rotas `/site/*` e `/contact`). Tudo o mais era da Academy. Cada lado tem agora login de administrador, segredos e banco próprios; nada é compartilhado.

## O que mudou neste repositório

- Removidos: serviços do site, mensagens de contato, configurações do site (API, banco, telas do painel, testes e variáveis `CORPORATE_URL` no CORS, `CONTACT_TO`, `RATE_LIMIT_CONTACT_MAX`, antispam).
- Migrações `init` e `admin_reports` reescritas sem essas tabelas (o projeto nunca foi implantado). Se você criou um banco de teste com as migrações antigas, crie um novo.
- Os tokens de acesso agora têm emissor/audiência `zinidtech-academy-api` / `zinidtech-academy-clients`: não valem na API institucional futura.
- Adicionado o suporte ao aluno (ver [`SUPPORT.md`](SUPPORT.md)).
- O rodapé da Academy leva ao Suporte da própria Academy, e não mais ao formulário do site institucional.
- A Academy ainda lê `CORPORATE_URL` só para os links "ZinidTech" e "Política de privacidade".
- Marca: este repositório guarda só os arquivos prontos da Academy, o símbolo da ZinidTech usado no build e os tokens de design (cópia; a origem fica no repositório `zinidtech`). As diretrizes de marca e os fontes de geração ficam lá.
- Pacotes de tipos e configuração compartilhados foram removidos (não eram usados pela Academy).

## O que não foi feito ainda

A Etapa 2 (limpar o repositório `zinidtech` e criar a API/banco institucionais) **não foi iniciada**. Até ela ser feita, o repositório `zinidtech` continua com o código antigo da Academy.
