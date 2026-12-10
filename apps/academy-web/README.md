# apps/academy-web

ZinidTech Academy (`cursos.zinidtech.com.br`): site público de cursos, área do aluno e validação pública de certificados. **Fases 10 e 11.**

Aplicação **estática em TypeScript, sem dependências de execução** (não é React/Vite; veja o porquê em [`docs/ACADEMY-WEB.md`](../../docs/ACADEMY-WEB.md)). A administração (Fase 11) fica no mesmo aplicativo, em `/admin`, só para `ADMIN` e `SUPER_ADMIN` (ver [`docs/ADMIN.md`](../../docs/ADMIN.md)).

```
npm run build -w @zinidtech/academy-web   # dist/
npm run serve -w @zinidtech/academy-web   # http://127.0.0.1:5174 (só desenvolvimento)
npm test -w @zinidtech/academy-web
```

Variáveis: `ACADEMY_URL`, `API_URL`, `ALLOW_INDEXING` e `CORPORATE_URL` (só o endereço do site institucional, usado em links).

Estrutura: `src/client/` (código do navegador: `api.ts`, `router.ts`, `pages.ts`, `actions.ts`, `views-*.ts`, `app.ts`), `src/build.ts` (gerador), `public/` (CSS e fontes), `test/` (112 testes) e `scripts/capture-fixtures.ts` (respostas reais da API para os testes).
