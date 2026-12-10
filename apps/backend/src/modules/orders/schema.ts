import { z } from 'zod';

export const MAX_ITEMS = 10;

export const createOrderSchema = z
  .object({
    courseIds: z
      .array(z.string().uuid())
      .min(1)
      .max(MAX_ITEMS)
      .refine((ids) => new Set(ids.map((i) => i.toLowerCase())).size === ids.length, 'Há cursos repetidos.'),
  })
  .strict();

export const payOrderSchema = z.object({ method: z.enum(['PIX', 'BOLETO', 'CREDIT_CARD']) }).strict();

export const refundSchema = z.object({ reason: z.string().trim().min(3).max(200).optional() }).strict();

export const ORDER_STATUSES = ['PENDING', 'PAID', 'CANCELLED', 'REFUNDED', 'EXPIRED'] as const;
