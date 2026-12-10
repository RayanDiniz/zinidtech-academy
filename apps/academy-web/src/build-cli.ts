import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildAcademy } from './build.ts';
import { configFromEnv } from './config.ts';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(appRoot, '..', '..');

try {
  const cfg = configFromEnv();
  const { files } = await buildAcademy(cfg, { appRoot, repoRoot, outDir: join(appRoot, 'dist') });
  console.log(`Academy gerada em apps/academy-web/dist (${files.length} arquivos)`);
  console.log(`  Academy:   ${cfg.academyUrl}`);
  console.log(`  Site:      ${cfg.siteUrl}`);
  console.log(`  API:       ${cfg.apiUrl}`);
  console.log(`  Indexação: ${cfg.allowIndexing ? 'permitida' : 'bloqueada (noindex e robots.txt)'}`);
} catch (err) {
  console.error(err);
  process.exitCode = 1;
}
