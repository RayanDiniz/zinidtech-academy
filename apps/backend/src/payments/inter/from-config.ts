import { readFileSync } from 'node:fs';
import type { Config } from '../../config.ts';
import { createInterGateway, type InterGateway } from './gateway.ts';
import { createMtlsTransport } from './transport.ts';

/** Monta o adaptador a partir da configuração, lendo o certificado e a chave dos arquivos (fora do repositório). */
export function createInterFromConfig(c: NonNullable<Config['inter']>): InterGateway {
  let cert: string;
  let key: string;
  try {
    cert = readFileSync(c.certFile, 'utf8');
    key = readFileSync(c.keyFile, 'utf8');
  } catch {
    throw new Error('Banco Inter: não foi possível ler INTER_CERT_FILE / INTER_KEY_FILE');
  }
  return createInterGateway({
    env: c.env, clientId: c.clientId, clientSecret: c.clientSecret, pixKey: c.pixKey, account: c.account ?? undefined, webhookToken: c.webhookToken,
    transport: createMtlsTransport({ cert, key }),
  });
}
