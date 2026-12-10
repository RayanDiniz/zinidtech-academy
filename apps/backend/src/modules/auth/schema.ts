import { z } from 'zod';
import { isValidCpf, normalizeCpf } from '../../security/cpf.ts';
import { validatePassword } from '../../security/password.ts';

export const NAME_MIN = 2;
export const NAME_MAX = 120;
export const EMAIL_MAX = 254;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export type Parsed<T> = { ok: true; value: T } | { ok: false; errors: Record<string, string> };

/** Junta espaços repetidos e remove os das pontas. */
export const cleanName = (v: string): string => v.replace(/\s+/g, ' ').trim();

export function nameError(name: string, requireFull: boolean): string | null {
  if (name.length < NAME_MIN) return 'Informe seu nome.';
  if (name.length > NAME_MAX) return `O nome deve ter no máximo ${NAME_MAX} caracteres.`;
  if (requireFull && !name.includes(' ')) return 'Informe seu nome completo.';
  // Sem caracteres de controle (evita injeção em e-mails e logs).
  if (/[\u0000-\u001f\u007f]/.test(name)) return 'O nome contém caracteres inválidos.';
  return null;
}

export function emailError(email: string): string | null {
  if (email === '') return 'Informe seu e-mail.';
  if (email.length > EMAIL_MAX || !EMAIL.test(email)) return 'Informe um e-mail válido.';
  return null;
}

const shape = (fields: Record<string, z.ZodTypeAny>) => z.object(fields);

function typeErrors(error: z.ZodError): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const issue of error.issues) errors[String(issue.path[0] ?? 'body')] ??= 'Valor inválido.';
  return errors;
}

export function parseRegister(body: unknown): Parsed<{ name: string; email: string; cpf: string; password: string }> {
  const r = shape({ name: z.string(), email: z.string(), cpf: z.string(), password: z.string(), consent: z.boolean().optional() }).safeParse(body);
  if (!r.success) return { ok: false, errors: typeObjectErrors(body, r.error) };
  const name = cleanName(r.data.name);
  const email = r.data.email.trim().toLowerCase();
  const errors: Record<string, string> = {};
  const ne = nameError(name, true);
  if (ne) errors.name = ne;
  const ee = emailError(email);
  if (ee) errors.email = ee;
  if (!isValidCpf(r.data.cpf)) errors.cpf = 'Informe um CPF válido.';
  const pe = validatePassword(r.data.password, { email, name });
  if (pe) errors.password = pe;
  if (r.data.consent !== true) errors.consent = 'É necessário aceitar a política de privacidade para criar a conta.';
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { name, email, cpf: normalizeCpf(r.data.cpf), password: r.data.password } };
}

/** Quando faltam campos, o erro de tipo vira "obrigatório" por campo (mais útil que "valor inválido"). */
function typeObjectErrors(body: unknown, error: z.ZodError): Record<string, string> {
  const errors = typeErrors(error);
  if (body !== null && typeof body === 'object') {
    for (const k of Object.keys(errors)) if ((body as Record<string, unknown>)[k] === undefined) errors[k] = 'Campo obrigatório.';
  }
  return errors;
}

export function parseEmailOnly(body: unknown): Parsed<{ email: string }> {
  const r = shape({ email: z.string() }).safeParse(body);
  if (!r.success) return { ok: false, errors: typeObjectErrors(body, r.error) };
  const email = r.data.email.trim().toLowerCase();
  const ee = emailError(email);
  return ee ? { ok: false, errors: { email: ee } } : { ok: true, value: { email } };
}

export function parseToken(body: unknown): Parsed<{ token: string }> {
  const r = shape({ token: z.string() }).safeParse(body);
  return r.success ? { ok: true, value: { token: r.data.token } } : { ok: false, errors: typeObjectErrors(body, r.error) };
}

export function parseLogin(body: unknown): Parsed<{ email: string; password: string }> {
  const r = shape({ email: z.string(), password: z.string() }).safeParse(body);
  if (!r.success) return { ok: false, errors: typeObjectErrors(body, r.error) };
  const email = r.data.email.trim().toLowerCase();
  if (email === '' || r.data.password === '' || r.data.password.length > 1024) return { ok: false, errors: { email: 'Informe e-mail e senha.' } };
  return { ok: true, value: { email, password: r.data.password } };
}

export function parseResetPassword(body: unknown): Parsed<{ token: string; password: string }> {
  const r = shape({ token: z.string(), password: z.string() }).safeParse(body);
  if (!r.success) return { ok: false, errors: typeObjectErrors(body, r.error) };
  const pe = validatePassword(r.data.password);
  return pe ? { ok: false, errors: { password: pe } } : { ok: true, value: { token: r.data.token, password: r.data.password } };
}

export function parseChangePassword(body: unknown): Parsed<{ currentPassword: string; newPassword: string }> {
  const r = shape({ currentPassword: z.string(), newPassword: z.string() }).safeParse(body);
  if (!r.success) return { ok: false, errors: typeObjectErrors(body, r.error) };
  if (r.data.currentPassword === '' || r.data.currentPassword.length > 1024) return { ok: false, errors: { currentPassword: 'Informe a senha atual.' } };
  return { ok: true, value: { currentPassword: r.data.currentPassword, newPassword: r.data.newPassword } };
}

export function parseRefresh(body: unknown): Parsed<{ refreshToken: string }> {
  const r = shape({ refreshToken: z.string() }).safeParse(body);
  return r.success ? { ok: true, value: { refreshToken: r.data.refreshToken } } : { ok: false, errors: typeObjectErrors(body, r.error) };
}
