import argon2 from 'argon2';
import type { PasswordHasher } from '../security/password.ts';

/**
 * Argon2id com os parâmetros mínimos recomendados pelo OWASP (19 MiB de memória, 2 iterações, 1 thread).
 * ESTE ADAPTADOR NÃO FOI EXECUTADO na Fase 5: o pacote `argon2` não estava instalado no ambiente de
 * desenvolvimento. Ele só chama a biblioteca; o restante da autenticação é testado com um hasher de teste.
 */
const OPTIONS = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export function createArgon2Hasher(): PasswordHasher {
  return {
    hash: (password) => argon2.hash(password, OPTIONS),
    async verify(hash, password) {
      try {
        return await argon2.verify(hash, password);
      } catch {
        return false;
      }
    },
    needsRehash: (hash) => argon2.needsRehash(hash, OPTIONS),
  };
}
