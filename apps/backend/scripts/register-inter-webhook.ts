/**
 * Cadastra no Banco Inter a URL que recebe as notificações de Pix.
 * Uso: PUBLIC_URL=https://cursos.zinidtech.com.br npm run inter:webhook -w apps/backend
 * Requer as variáveis INTER_* e a URL pública da API (https). NUNCA foi executado contra o Inter.
 */
import { loadConfig } from '../src/config.ts';
import { createInterFromConfig } from '../src/payments/inter/from-config.ts';

const config = loadConfig(process.env);
if (config.inter === null) {
  process.stderr.write('Configure as variáveis INTER_* antes (ver .env.example).\n');
  process.exit(1);
}
const publicUrl = process.env.PUBLIC_URL;
if (publicUrl === undefined || !publicUrl.startsWith('https://')) {
  process.stderr.write('Defina PUBLIC_URL com a URL pública https da API (ex.: https://cursos.zinidtech.com.br).\n');
  process.exit(1);
}
try {
  await createInterFromConfig(config.inter).registerWebhook(publicUrl);
  process.stdout.write(`Webhook de Pix cadastrado no Inter (${config.inter.env}).\n`);
} catch (err) {
  process.stderr.write(`Falhou: ${err instanceof Error ? err.message : 'erro desconhecido'}\n`);
  process.exit(1);
}
