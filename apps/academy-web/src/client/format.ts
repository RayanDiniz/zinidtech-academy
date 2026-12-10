const TZ = 'America/Sao_Paulo';

/** 19699 -> "R$ 196,99". Determinístico (não depende de ICU). */
export function brl(cents: number): string {
  const neg = cents < 0;
  const abs = Math.abs(Math.trunc(cents));
  const reais = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${neg ? '-' : ''}R$ ${reais},${String(abs % 100).padStart(2, '0')}`;
}

/** 5400 -> "1 h 30 min"; 2700 -> "45 min"; 0 -> "". */
export function duration(seconds: number | null | undefined): string {
  if (!seconds || seconds <= 0) return '';
  const min = Math.max(1, Math.round(seconds / 60));
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

export const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export function hours(n: number): string {
  return n === 1 ? '1 hora' : `${n} horas`;
}

const dateFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' });
const dateTimeFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** ISO -> "30/05/2026" no fuso de Brasília. Valor inválido ou nulo vira "—". */
export function dateBR(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : dateFmt.format(d);
}

export function dateTimeBR(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : dateTimeFmt.format(d).replace(',', '');
}

export const LEVELS: Record<string, string> = { BEGINNER: 'Iniciante', INTERMEDIATE: 'Intermediário', ADVANCED: 'Avançado' };
export const LESSON_TYPES: Record<string, string> = { VIDEO: 'Vídeo', TEXT: 'Texto', FILE: 'Arquivo' };
export const ORDER_STATUS: Record<string, string> = { PENDING: 'Aguardando pagamento', PAID: 'Pago', CANCELLED: 'Cancelado', REFUNDED: 'Reembolsado', EXPIRED: 'Expirado' };
export const PAYMENT_STATUS: Record<string, string> = { PENDING: 'Pendente', CONFIRMED: 'Confirmado', FAILED: 'Falhou', REFUNDED: 'Reembolsado', CANCELLED: 'Cancelado' };

export const label = (map: Record<string, string>, key: string): string => map[key] ?? key;

/** Só aceita imagens https (a API valida na entrada; aqui é a segunda barreira). */
export function safeImage(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  try {
    return new URL(url).protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/** Código do certificado: tira espaços, maiúsculas. O servidor valida o formato de verdade. */
export const normalizeCode = (s: string): string => s.trim().toUpperCase();

// ---------------------------------------------------------------------------
// Painel administrativo
// ---------------------------------------------------------------------------

/** "197", "197,5", "197,50", "1.970,00", "R$ 197,00" -> centavos. Vazio ou inválido -> null. Nunca usa ponto flutuante. */
export function parseReais(input: string | undefined | null): number | null {
  if (typeof input !== 'string') return null;
  const s = input.replace(/^\s*R\$\s*/i, '').trim();
  if (s === '') return null;
  const m = /^(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const reais = Number((m[1] as string).replace(/\./g, ''));
  const cents = Number((m[2] ?? '').padEnd(2, '0') || '0');
  const total = reais * 100 + cents;
  return Number.isSafeInteger(total) ? total : null;
}

/** 19699 -> "196,99" (valor para preencher um campo de texto). */
export function reaisInput(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return '';
  return `${Math.floor(cents / 100)},${String(cents % 100).padStart(2, '0')}`;
}

/** Fuso de Brasília é fixo em UTC−3 (sem horário de verão desde 2019). */
const BRT_MS = 3 * 3600_000;

/** ISO -> "2026-06-01T09:00" (valor de <input type="datetime-local">, horário de Brasília). */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  return Number.isNaN(t) ? '' : new Date(t - BRT_MS).toISOString().slice(0, 16);
}

/** "2026-06-01T09:00" (Brasília) -> ISO em UTC. Vazio ou inválido -> null. */
export function fromLocalInput(v: string | undefined | null): string | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return null;
  const t = Date.parse(`${v}:00Z`);
  return Number.isNaN(t) ? null : new Date(t + BRT_MS).toISOString();
}

/** Texto com uma linha por item -> lista (sem linhas vazias). */
export const splitLines = (v: string | undefined | null): string[] => (v ?? '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');

/** Célula de CSV (separador ";", como o Excel em português espera; a vírgula decimal não precisa de aspas): aspas dobradas e, contra injeção de fórmula em planilhas, apóstrofo antes de = + - @ e tabulação. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+([.,]\d+)?$/.test(s)) s = `'${s}`;
  return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const csvRow = (cells: unknown[]): string => cells.map(csvCell).join(';');

export const COURSE_STATUS: Record<string, string> = { DRAFT: 'Rascunho', PUBLISHED: 'Publicado', ARCHIVED: 'Arquivado' };
export const PUBLISH_STATUS: Record<string, string> = { DRAFT: 'Rascunho', PUBLISHED: 'Publicado' };
export const ENROLLMENT_STATUS: Record<string, string> = { ACTIVE: 'Ativa', SUSPENDED: 'Suspensa', EXPIRED: 'Vencida', CANCELLED: 'Cancelada' };
export const CERT_STATUS: Record<string, string> = { ISSUED: 'Emitido', REVOKED: 'Revogado' };
export const USER_STATUS: Record<string, string> = { PENDING: 'Pendente', ACTIVE: 'Ativo', SUSPENDED: 'Suspenso', DELETED: 'Apagado' };
export const ROLE_LABEL: Record<string, string> = { SUPER_ADMIN: 'Super administrador', ADMIN: 'Administrador', INSTRUCTOR: 'Instrutor', STUDENT: 'Aluno' };
export const SUPPORT_STATUS: Record<string, string> = { OPEN: 'Aguardando a equipe', ANSWERED: 'Respondido', CLOSED: 'Encerrado' };
export const SUPPORT_CATEGORY: Record<string, string> = {
  PRE_SALE: 'Dúvida antes de comprar',
  PAYMENT_ACCESS: 'Pagamento ou acesso',
  CERTIFICATE: 'Certificado',
  PRIVACY: 'Dados pessoais (LGPD)',
  OTHER: 'Outro assunto',
};
export const SOURCE_LABEL: Record<string, string> = { PAYMENT: 'Pagamento', ADMIN: 'Liberação administrativa' };
export const ACCESS_LABEL: Record<string, string> = { LIFETIME: 'Vitalício', TEMPORARY: 'Temporário' };
