import { createHmac, randomBytes } from 'node:crypto';

/** Token opaco aleatório de 256 bits (refresh token, confirmação de e-mail, recuperação de senha). */
export function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Formato esperado de um token recebido; recusa lixo antes de qualquer consulta ao banco. */
export function isWellFormedToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
}

/**
 * Hash para guardar no banco. HMAC-SHA256 com segredo do servidor: um vazamento só do banco
 * não permite validar nem forjar tokens. Os tokens têm 256 bits de entropia, então não precisam de hash lento.
 */
export function hashToken(token: string, secret: string): string {
  return createHmac('sha256', secret).update(token).digest('hex');
}
