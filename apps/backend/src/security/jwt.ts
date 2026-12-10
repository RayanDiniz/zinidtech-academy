import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * JWT HS256 mínimo e ESTRITO para o token de acesso. Escrito sobre node:crypto (sem dependência) para
 * poder ser testado integralmente. Recusa qualquer algoritmo que não seja HS256 (inclusive "none"),
 * compara a assinatura em tempo constante e exige exp, iss, aud, sub e sid.
 */
export interface AccessClaims {
  sub: string;
  sid: string;
  role: string;
  iat: number;
  exp: number;
  iss: string;
  aud: string;
}

export type VerifyResult = { ok: true; claims: AccessClaims } | { ok: false; reason: 'malformed' | 'signature' | 'expired' | 'claims' };

const b64 = (b: Buffer | string): string => Buffer.from(b).toString('base64url');
const B64URL = /^[A-Za-z0-9_-]+$/;
const HEADER = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));

function sign(data: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(data).digest();
}

export function signAccessToken(
  input: { sub: string; sid: string; role: string },
  secret: string,
  opts: { ttlSeconds: number; issuer: string; audience: string; nowSeconds: number },
): string {
  const claims: AccessClaims = {
    sub: input.sub,
    sid: input.sid,
    role: input.role,
    iat: opts.nowSeconds,
    exp: opts.nowSeconds + opts.ttlSeconds,
    iss: opts.issuer,
    aud: opts.audience,
  };
  const body = `${HEADER}.${b64(JSON.stringify(claims))}`;
  return `${body}.${b64(sign(body, secret))}`;
}

export function verifyAccessToken(
  token: string,
  secret: string,
  opts: { issuer: string; audience: string; nowSeconds: number },
): VerifyResult {
  if (token.length > 4096) return { ok: false, reason: 'malformed' };
  const parts = token.split('.');
  if (parts.length !== 3 || !parts.every((p) => p !== '' && B64URL.test(p))) return { ok: false, reason: 'malformed' };
  const [h, p, s] = parts as [string, string, string];

  // O cabeçalho precisa ser exatamente o que nós emitimos: bloqueia "alg: none" e troca de algoritmo.
  if (h !== HEADER) return { ok: false, reason: 'malformed' };

  const expected = sign(`${h}.${p}`, secret);
  const given = Buffer.from(s, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: 'signature' };

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return { ok: false, reason: 'malformed' };
  const c = payload as Record<string, unknown>;
  const isStr = (v: unknown): v is string => typeof v === 'string' && v !== '';
  if (!isStr(c.sub) || !isStr(c.sid) || !isStr(c.role) || !isStr(c.iss) || !isStr(c.aud)) return { ok: false, reason: 'claims' };
  if (typeof c.exp !== 'number' || typeof c.iat !== 'number' || !Number.isFinite(c.exp) || !Number.isFinite(c.iat)) return { ok: false, reason: 'claims' };
  if (c.iss !== opts.issuer || c.aud !== opts.audience) return { ok: false, reason: 'claims' };
  if (c.exp <= opts.nowSeconds) return { ok: false, reason: 'expired' };
  // Tolerância de 60 s para relógios levemente diferentes; emitido "no futuro" além disso é suspeito.
  if (c.iat > opts.nowSeconds + 60) return { ok: false, reason: 'claims' };
  return { ok: true, claims: { sub: c.sub, sid: c.sid, role: c.role, iat: c.iat, exp: c.exp, iss: c.iss, aud: c.aud } };
}
