import type { GatewayRegistry, PaymentGateway, PaymentMethod } from '../ports.ts';

/** Reúne os gateways configurados. Sem nenhum, os pagamentos ficam indisponíveis (503) — nada é simulado. */
export function createGatewayRegistry(gateways: readonly PaymentGateway[]): GatewayRegistry {
  return {
    byProvider: (provider: string) => gateways.find((g) => g.provider === provider),
    forMethod: (method: PaymentMethod) => gateways.find((g) => g.methods.includes(method)),
  };
}
