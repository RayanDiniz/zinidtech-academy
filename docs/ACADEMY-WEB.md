# ZinidTech Academy: aplicação web

**Estado:** implementada em `apps/academy-web`, em parte (ver [O que não foi verificado](#o-que-não-foi-verificado) e [O que não existe](#o-que-não-existe)). É a parte do **aluno** e a página pública de validação. A **administração** mora no mesmo aplicativo, em `/admin`, e está descrita em [`ADMIN.md`](ADMIN.md); o **suporte ao aluno** está em [`SUPPORT.md`](SUPPORT.md); este documento trata do aluno.

## Decisão: sem framework

A stack planejada na Fase 1 era React, Vite, Tailwind, React Router, Axios e TanStack Query. **Não foi usada**, pelo mesmo motivo que levou o site institucional a também ser estático: o ambiente de desenvolvimento não instala pacotes, e uma interface que não pode ser executada nem testada não deve ser entregue como pronta. A Academy é **TypeScript sem dependências de execução**, estática (HTML, CSS e JavaScript prontos em `dist/`).

- Em vez do React: *views* são funções que devolvem HTML com escape automático (`html```), e um roteador pequeno usa a History API.
- Em vez do Axios/TanStack Query: `api.ts` (fetch, sessão, renovação de token).
- O TypeScript é convertido por `module.stripTypeScriptTypes` do Node (só sintaxe apagável; imports `.ts` viram `.js`). Essa função é marcada como experimental pelo Node; o build mostra um aviso.
- Migrar para React/Vite depois é possível: as regras (`api.ts`, `pages.ts`, `actions.ts`) não dependem de DOM; só as *views* e o `app.ts` seriam reescritos.

## Telas

| Caminho | Tela | Acesso |
|---|---|---|
| `/` | Início: como funciona e cursos | público |
| `/cursos` | Catálogo com busca, categoria, nível, ordenação e paginação | público |
| `/cursos/:slug` | Detalhe, programa, preço, comprar/matricular | público |
| `/entrar`, `/cadastrar`, `/esqueci-senha`, `/redefinir-senha?token=`, `/confirmar-email?token=` | Conta | público (login e cadastro só sem sessão) |
| `/privacidade` | Política de privacidade (texto de `docs/POLITICA-PRIVACIDADE.md`, gerado por `npm run gen:policy -w apps/academy-web`) | público |
| `/validar` e `/validar/:codigo` | Validação pública de certificado | público |
| `/painel` | Meus cursos e progresso | aluno |
| `/painel/cursos/:slug` | Módulos e aulas, retomada | aluno matriculado |
| `/painel/cursos/:slug/aulas/:id` | Aula (texto), concluir/reabrir, anterior/próxima | aluno matriculado |
| `/painel/cursos/:slug/avaliacao` | Avaliação: iniciar, responder, enviar, resultado, histórico | aluno matriculado |
| `/painel/certificados` | Emitir, baixar PDF, ver validação | aluno |
| `/painel/pedidos`, `/painel/pedidos/:id` | Compras, PIX, cancelar | aluno |
| `/painel/suporte`, `/painel/suporte/:id` | Suporte: abrir pedido, acompanhar e responder | aluno |
| `/painel/perfil` | Dados, troca de senha, sair de todos os dispositivos | aluno |

## Como funciona

- **Sessão.** O token de acesso (curto) fica só na memória. O token de renovação fica em `localStorage` (para a pessoa continuar logada ao recarregar). Isso expõe o token a um XSS, por isso: a política de conteúdo (CSP) só permite scripts do próprio domínio, todo texto vindo da API é escapado, e a API gira o token a cada uso e encerra a sessão se um token antigo reaparecer. A alternativa (cookie `HttpOnly`) exigiria mudar a API. Se `localStorage` não estiver disponível, a sessão fica só na aba.
- **Renovação.** 401 renova uma vez e repete; chamadas simultâneas esperam a mesma renovação; renova antes de expirar (margem de 30 s); falha de rede ou 5xx na renovação **não** derruba a sessão.
- **O servidor decide.** A tela nunca calcula elegibilidade, nota, preço ou certificado: mostra o que a API devolve. Os textos de regra (80%, nota 7,0) são os mesmos que a API aplica.
- **Segurança de conteúdo.** `index.html` e `_headers` trazem CSP `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' <API>`; sem script nem estilo inline. Imagens de capa só `https`. Redirecionamento após login só para caminho interno.
- **Acessibilidade.** Link "pular para o conteúdo", rótulos em todos os campos, erros por campo anunciados (`role="alert"`), foco movido para o título a cada tela, `progress` nativo, `prefers-reduced-motion`.
- **Roteamento no servidor de arquivos.** Qualquer caminho deve devolver `index.html`. O build gera `_redirects` (`/* /index.html 200`, formato Netlify) e `404.html` igual ao `index.html` (para hospedagens sem regra de reescrita). **A hospedagem ainda não foi escolhida** (ver `DEPLOYMENT.md`).

## Mudanças na API feitas nesta fase

O frontend mostrou lacunas reais, corrigidas no backend (com testes):
- A vitrine pública (`GET /courses`, `/courses/:slug`) passou a trazer o **`id`** do curso (o pedido de compra exige o UUID). Módulos e aulas continuam sem id público.
- `GET /me/courses` e `GET /me/courses/:slug` passaram a trazer **`courseId`** (a emissão de certificado exige o UUID).
- O CORS passou a expor `Content-Disposition`, `X-Request-Id` e `Retry-After` (sem isso o navegador esconde o nome do PDF).

## Configuração e execução

Variáveis (as do `.env.example`): `ACADEMY_URL`, `API_URL`, `ALLOW_INDEXING` e `CORPORATE_URL` (só o endereço do site institucional, usado nos links "ZinidTech" e "Política de privacidade"). Sem elas usa os domínios de produção planejados; fora do domínio de produção sai `noindex`.

```
npm run build -w @zinidtech/academy-web     # gera apps/academy-web/dist
npm run serve -w @zinidtech/academy-web     # servidor local (porta 5174), só para desenvolvimento
npm test -w @zinidtech/academy-web
```

Para testar contra a API local, suba a API com `ACADEMY_URL` igual ao endereço onde a Academy é servida (o CORS libera só essa origem).

## O que foi verificado

- **Testes** automáticos (Node; a suíte inteira da Academy está em 188, incluindo painel e suporte): formatação, escape de HTML, roteador, cliente da API (login, renovação única, margem, falha de rede, download), carregadores e *views* com **respostas reais da API** (`test/fixtures/api.json`, gerado por `scripts/capture-fixtures.ts` a partir do núcleo real do backend), conteúdo hostil nunca vira HTML, ações, build (CSP, sem inline, JavaScript válido que carrega, sem credenciais). Verificado por mutação: quebrar o escape ou o botão de download derruba testes.
- **Navegador real (Chrome headless, Playwright)** contra o núcleo HTTP real da API com repositórios em memória (não é o Express nem o PostgreSQL): 26 verificações de ponta a ponta passaram: catálogo e filtro; título hostil escapado; compra sem login volta ao curso depois do login; login errado; pedido, PIX, confirmação e pedido pago; aulas e progresso; avaliação com questão em branco (confirmação), reprovação e aprovação; emissão e **download do PDF** (nome e `%PDF`); validação pública (sem CPF nem e-mail, inexistente); rota privada redireciona; matrícula gratuita; sessão persiste ao recarregar; perfil; sair; 404. Esse teste achou dois defeitos reais (cabeçalho do PDF escondido pelo CORS; estilos de formulário ausentes), já corrigidos.
- CORS real: o navegador (origem `localhost:5173`) chamou a API com o CORS do backend, sem contornos.

## O que não foi verificado

- Esse teste de navegador **não está no repositório** (depende de um servidor de verificação com os repositórios em memória do backend); foi executado aqui e descrito acima, mas não roda sozinho com `npm test`.
- Contra a API **real** (Express, Prisma, PostgreSQL, SMTP): não. Cadastro, e-mail de confirmação e recuperação de senha só foram testados contra respostas reais capturadas e a API em memória, sem e-mail de verdade.
- Safari, Firefox e celulares reais: não. Só Chrome (inclusive viewport estreito, 390 px).
- Leitor de tela e contraste medido: não verificados (as práticas de acessibilidade acima foram aplicadas, não auditadas).
- Pagamento: o PIX só foi exercitado com o gateway de teste. Com a API sem gateway, "Gerar PIX" mostra o erro 503 do servidor.

## O que não existe

- **Reprodução de vídeo** e **download de anexos**: não há provedor definido nem envio de arquivos. A aula de vídeo mostra um aviso, sem player.
- Boleto e cartão; só PIX.
- Páginas de curso **não são pré-renderizadas**: o título, a descrição e o conteúdo vêm do JavaScript. Buscadores que não executam JavaScript veem só o esqueleto; as páginas de curso não têm metadados próprios para redes sociais nem *sitemap*. Pré-renderizar o catálogo no build é possível depois.
- Texto da política de privacidade: o link aponta para `/privacidade/` do site institucional (repositório `zinidtech`), que tem texto provisório.
- Recuperação por captcha/anti-robô no cadastro (decisão pendente).
- O rodapé deixou de apontar para o formulário de contato do site institucional: agora leva ao Suporte da própria Academy (exige login).
