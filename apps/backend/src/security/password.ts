/** Porta do hash de senha. A implementação real (Argon2id) está em src/infra/argon2-hasher.ts. */
export interface PasswordHasher {
  hash(password: string): Promise<string>;
  /** Nunca lança: hash inválido ou senha errada resultam em false. */
  verify(hash: string, password: string): Promise<boolean>;
  needsRehash(hash: string): boolean;
}

export const PASSWORD_MIN = 10;
/** Teto para evitar que senhas gigantes virem ataque de consumo de CPU/memória no hash. */
export const PASSWORD_MAX = 128;

/** Senhas muito comuns (comparadas sem maiúsculas e sem separadores). Lista curta, não substitui checagem contra vazamentos. */
const COMMON = new Set([
  'password', 'password1', 'password123', 'passw0rd', 'senha123', 'senha1234', 'senha12345', 'senhasenha', 'minhasenha', 'minhasenha123',
  '1234567890', '12345678910', '123456789012', '0123456789', '1q2w3e4r5t', '1qaz2wsx3edc', 'qwertyuiop', 'qwerty123', 'qwerty1234', 'qwertyuiop123',
  'abcdefghij', 'abc1234567', 'abcd123456', 'iloveyou123', 'admin12345', 'administrator', 'administrador', 'adminadmin', 'letmein123', 'welcome123',
  'zinidtech', 'zinidtech1', 'zinidtech123', 'zinidtech2024', 'zinidtech2025', 'zinidtech2026', 'academy123', 'mudar123456', 'trocar123456', 'brasil2026',
  'brasil12345', 'corinthians', 'flamengo123', 'palmeiras123', 'futebol123', 'mudarsenha', 'senhaforte', 'senhaforte123', 'cadeado123', 'computador1',
]);

export function validatePassword(password: string, ctx: { email?: string; name?: string } = {}): string | null {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN) return `A senha deve ter pelo menos ${PASSWORD_MIN} caracteres.`;
  if (password.length > PASSWORD_MAX) return `A senha deve ter no máximo ${PASSWORD_MAX} caracteres.`;
  const flat = password.toLowerCase().replace(/[\s._-]/g, '');
  if (COMMON.has(flat)) return 'Esta senha é muito comum. Escolha outra.';
  if (/^(.)\1+$/.test(flat)) return 'A senha não pode repetir o mesmo caractere.';
  if (/^\d+$/.test(flat)) return 'A senha não pode ter apenas números.';
  const local = (ctx.email ?? '').split('@')[0]?.toLowerCase() ?? '';
  if (local.length >= 4 && flat.includes(local.replace(/[\s._-]/g, ''))) return 'A senha não pode conter o seu e-mail.';
  const firstName = (ctx.name ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  if (firstName.length >= 4 && flat === firstName.replace(/[\s._-]/g, '')) return 'A senha não pode ser o seu nome.';
  return null;
}
