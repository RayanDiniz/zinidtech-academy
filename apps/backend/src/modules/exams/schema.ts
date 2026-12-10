import { z } from 'zod';
import type { ExamRecord, ExamWrite, QuestionWrite } from '../../ports.ts';

/** Nota mínima padrão da especificação. */
export const DEFAULT_PASSING_GRADE = 7;
/** Padrão ao criar a prova (decisão do projeto; a especificação só diz "configurável"). `null` = ilimitado. */
export const DEFAULT_MAX_ATTEMPTS = 3;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 6;

const twoDecimals = (v: number): boolean => Math.abs(v * 100 - Math.round(v * 100)) < 1e-9;
const text = (min: number, max: number) => z.string().trim().min(min).max(max);

const examShape = {
  title: text(3, 150),
  description: z.string().trim().max(5000).nullable().optional(),
  passingGrade: z.number().min(0).max(10).refine(twoDecimals, 'Use no máximo 2 casas decimais.'),
  maxAttempts: z.number().int().min(1).max(100).nullable(),
  timeLimitMinutes: z.number().int().min(1).max(1440).nullable(),
};

export const createExamSchema = z
  .object({ ...examShape, passingGrade: examShape.passingGrade.optional(), maxAttempts: examShape.maxAttempts.optional(), timeLimitMinutes: examShape.timeLimitMinutes.optional() })
  .strict();
export const updateExamSchema = z
  .object({ title: examShape.title.optional(), description: examShape.description, passingGrade: examShape.passingGrade.optional(), maxAttempts: examShape.maxAttempts.optional(), timeLimitMinutes: examShape.timeLimitMinutes.optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Informe ao menos um campo.' });

export const questionSchema = z
  .object({
    statement: text(3, 2000),
    weight: z.number().min(0.01).max(100).refine(twoDecimals, 'Use no máximo 2 casas decimais.').optional(),
    options: z
      .array(z.object({ text: text(1, 500), isCorrect: z.boolean() }).strict())
      .min(MIN_OPTIONS)
      .max(MAX_OPTIONS),
  })
  .strict()
  .superRefine((q, ctx) => {
    const correct = q.options.filter((o) => o.isCorrect).length;
    if (correct !== 1) ctx.addIssue({ code: 'custom', path: ['options'], message: 'Marque exatamente uma alternativa como correta.' });
    const texts = q.options.map((o) => o.text.toLocaleLowerCase('pt-BR'));
    if (new Set(texts).size !== texts.length) ctx.addIssue({ code: 'custom', path: ['options'], message: 'Há alternativas repetidas.' });
  });

export const answerSchema = z.object({ optionId: z.string().uuid() }).strict();

export function toExamWrite(v: z.infer<typeof createExamSchema>): ExamWrite {
  return {
    title: v.title,
    description: v.description ?? null,
    passingGrade: v.passingGrade ?? DEFAULT_PASSING_GRADE,
    maxAttempts: v.maxAttempts === undefined ? DEFAULT_MAX_ATTEMPTS : v.maxAttempts,
    timeLimitMinutes: v.timeLimitMinutes ?? null,
  };
}
export const toQuestionWrite = (v: z.infer<typeof questionSchema>): QuestionWrite => ({ statement: v.statement, weight: v.weight ?? 1, options: v.options.map((o) => ({ text: o.text, isCorrect: o.isCorrect })) });

/** Por que a prova ainda não pode ser publicada (mensagens por questão). Vazio = pode. */
export function publishProblems(exam: ExamRecord): string[] {
  if (exam.questions.length === 0) return ['Adicione ao menos uma questão.'];
  const out: string[] = [];
  for (const q of exam.questions) {
    const n = q.options.length;
    const correct = q.options.filter((o) => o.isCorrect).length;
    if (n < MIN_OPTIONS || n > MAX_OPTIONS) out.push(`Questão ${q.position}: use de ${MIN_OPTIONS} a ${MAX_OPTIONS} alternativas.`);
    else if (correct !== 1) out.push(`Questão ${q.position}: marque exatamente uma alternativa correta.`);
  }
  return out;
}
