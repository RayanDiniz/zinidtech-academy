/**
 * Preço efetivo de um curso numa data. É a ÚNICA fonte de verdade do preço: a vitrine mostra este valor
 * e o pedido (Fase 8) deve recalculá-lo no servidor com esta mesma função, nunca confiar no que o cliente envia.
 */
export interface Priced {
  priceCents: number;
  currency: string;
  promo: { priceCents: number; startsAt: Date | null; endsAt: Date | null } | null;
}

export interface EffectivePrice {
  currency: string;
  /** Valor a cobrar agora, em centavos. */
  amountCents: number;
  /** Preço cheio, em centavos. */
  fullCents: number;
  promotional: { endsAt: string | null } | null;
}

export function promoActive(promo: Priced['promo'], now: Date): boolean {
  if (promo === null) return false;
  const t = now.getTime();
  if (promo.startsAt !== null && t < promo.startsAt.getTime()) return false;
  if (promo.endsAt !== null && t >= promo.endsAt.getTime()) return false;
  return true;
}

export function effectivePrice(course: Priced, now: Date): EffectivePrice {
  const active = course.promo !== null && promoActive(course.promo, now);
  return {
    currency: course.currency,
    amountCents: active && course.promo !== null ? course.promo.priceCents : course.priceCents,
    fullCents: course.priceCents,
    promotional: active && course.promo !== null ? { endsAt: course.promo.endsAt?.toISOString() ?? null } : null,
  };
}
