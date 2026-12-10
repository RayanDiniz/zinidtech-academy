import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

const AAD = Buffer.from('zinidtech:cpf:v1');

/**
 * Proteção do CPF (LGPD): nunca vai ao banco em texto puro.
 *  - hash: HMAC-SHA256 do CPF (só dígitos) com chave do servidor, hexadecimal. É o "índice cego":
 *    garante unicidade e permite buscar por CPF sem guardar o número.
 *  - encrypted: AES-256-GCM (IV aleatório de 12 bytes, autenticado), para quando o número for
 *    realmente necessário (ex.: emissão de cobrança na Fase 8). Formato: v1.<iv>.<tag>.<texto>.
 * As chaves ficam em variáveis de ambiente, fora do banco. O prefixo "v1" permite rotacionar chaves no futuro.
 */
export class CpfProtector {
  private readonly encKey: Buffer;
  private readonly hashKey: Buffer;

  constructor(keys: { encryptionKeyBase64: string; hashKeyBase64: string }) {
    this.encKey = Buffer.from(keys.encryptionKeyBase64, 'base64');
    this.hashKey = Buffer.from(keys.hashKeyBase64, 'base64');
    if (this.encKey.length !== 32) throw new Error('CPF_ENCRYPTION_KEY deve ter exatamente 32 bytes (base64)');
    if (this.hashKey.length < 32) throw new Error('CPF_HASH_KEY deve ter ao menos 32 bytes (base64)');
    if (this.encKey.equals(this.hashKey)) throw new Error('CPF_ENCRYPTION_KEY e CPF_HASH_KEY devem ser diferentes');
  }

  blindIndex(cpfDigits: string): string {
    return createHmac('sha256', this.hashKey).update(`cpf:${cpfDigits}`).digest('hex');
  }

  encrypt(cpfDigits: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.encKey, iv);
    cipher.setAAD(AAD);
    const ct = Buffer.concat([cipher.update(cpfDigits, 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
  }

  /** Lança se o valor foi adulterado ou cifrado com outra chave. */
  decrypt(stored: string): string {
    const [v, iv, tag, ct] = stored.split('.');
    if (v !== 'v1' || iv === undefined || tag === undefined || ct === undefined) throw new Error('formato de CPF cifrado inválido');
    const decipher = createDecipheriv('aes-256-gcm', this.encKey, Buffer.from(iv, 'base64url'));
    decipher.setAAD(AAD);
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8');
  }

  protect(cpfDigits: string): { hash: string; encrypted: string } {
    return { hash: this.blindIndex(cpfDigits), encrypted: this.encrypt(cpfDigits) };
  }
}
