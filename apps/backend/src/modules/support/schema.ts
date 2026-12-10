import { z } from 'zod';

export const CATEGORIES = ['PRE_SALE', 'PAYMENT_ACCESS', 'CERTIFICATE', 'PRIVACY', 'OTHER'] as const;
export const STATUSES = ['OPEN', 'ANSWERED', 'CLOSED'] as const;

/** Rótulos para e-mail e documentação. As telas têm os próprios rótulos. */
export const CATEGORY_LABEL: Record<(typeof CATEGORIES)[number], string> = {
  PRE_SALE: 'Dúvida antes de comprar',
  PAYMENT_ACCESS: 'Pagamento ou acesso',
  CERTIFICATE: 'Certificado',
  PRIVACY: 'Dados pessoais (LGPD)',
  OTHER: 'Outro assunto',
};

export const LIMITS = Object.freeze({ subjectMin: 3, subjectMax: 120, bodyMin: 2, bodyMax: 4000, maxOpenPerUser: 5 });

export const openTicketSchema = z
  .object({
    category: z.enum(CATEGORIES),
    subject: z.string().trim().min(LIMITS.subjectMin).max(LIMITS.subjectMax),
    message: z.string().trim().min(LIMITS.bodyMin).max(LIMITS.bodyMax),
  })
  .strict();

export const replySchema = z.object({ message: z.string().trim().min(LIMITS.bodyMin).max(LIMITS.bodyMax) }).strict();

export const statusSchema = z.object({ status: z.enum(['OPEN', 'CLOSED']) }).strict();
