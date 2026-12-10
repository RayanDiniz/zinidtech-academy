import type { Config } from '../../config.ts';
import { createFetchTransport } from '../fetch-transport.ts';
import { createMercadoPagoGateway } from './gateway.ts';

export function createMercadoPagoFromConfig(c: NonNullable<Config['mercadoPago']>) {
  return createMercadoPagoGateway({
    accessToken: c.accessToken,
    webhookSecret: c.webhookSecret,
    transport: createFetchTransport(),
  });
}
