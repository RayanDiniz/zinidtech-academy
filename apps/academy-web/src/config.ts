export interface AcademyConfig {
  /** Origem da Academy, sem barra final. Ex.: https://cursos.zinidtech.com.br */
  academyUrl: string;
  /** Origem do site institucional. */
  siteUrl: string;
  /** Origem da API. O navegador conversa direto com ela (CORS liberado para a Academy). */
  apiUrl: string;
  /** Se falso, as páginas saem com noindex e o robots.txt bloqueia tudo. */
  allowIndexing: boolean;
}

export const PRODUCTION_ACADEMY_URL = 'https://cursos.zinidtech.com.br';

function origin(name: string, value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} inválida: "${value}" (use uma URL completa, como https://exemplo.com.br)`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`${name} deve começar com http:// ou https://`);
  return url.origin;
}

/**
 * Variáveis: ACADEMY_URL, CORPORATE_URL, API_URL, ALLOW_INDEXING (as mesmas do .env.example).
 * Sem variáveis usa os domínios de produção planejados; a API, por padrão, fica na mesma origem da Academy (caminho /api). A indexação só é liberada por padrão
 * no domínio de produção, para que ambientes de teste não apareçam em buscadores.
 */
export function configFromEnv(env: Record<string, string | undefined> = process.env): AcademyConfig {
  const academyUrl = origin('ACADEMY_URL', env.ACADEMY_URL || PRODUCTION_ACADEMY_URL);
  const siteUrl = origin('CORPORATE_URL', env.CORPORATE_URL || 'https://zinidtech.com.br');
  const apiUrl = origin('API_URL', env.API_URL || academyUrl);
  const flag = env.ALLOW_INDEXING?.trim().toLowerCase();
  if (flag !== undefined && flag !== '' && flag !== 'true' && flag !== 'false') throw new Error('ALLOW_INDEXING deve ser "true" ou "false"');
  const allowIndexing = flag ? flag === 'true' : academyUrl === PRODUCTION_ACADEMY_URL;
  return { academyUrl, siteUrl, apiUrl, allowIndexing };
}
