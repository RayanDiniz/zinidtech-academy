import { z } from 'zod';
import { validationError } from './errors.ts';

/** Mensagens em português para os erros de tipo/tamanho mais comuns do Zod. */
const errorMap: z.ZodErrorMap = (issue, ctx) => {
  switch (issue.code) {
    case 'invalid_type':
      return { message: ctx.data === undefined ? 'Campo obrigatório.' : 'Valor inválido.' };
    case 'too_small':
      if (issue.type === 'string') return { message: issue.minimum === 1 ? 'Campo obrigatório.' : `Informe ao menos ${issue.minimum} caracteres.` };
      if (issue.type === 'array') return { message: `Informe ao menos ${issue.minimum} item(ns).` };
      return { message: `O valor mínimo é ${issue.minimum}.` };
    case 'too_big':
      if (issue.type === 'string') return { message: `Use no máximo ${issue.maximum} caracteres.` };
      if (issue.type === 'array') return { message: `Informe no máximo ${issue.maximum} itens.` };
      return { message: `O valor máximo é ${issue.maximum}.` };
    case 'invalid_enum_value':
      return { message: `Use um destes valores: ${issue.options.join(', ')}.` };
    case 'unrecognized_keys':
      return { message: 'Campo não reconhecido.' };
    case 'invalid_string':
      return { message: issue.validation === 'uuid' ? 'Identificador inválido.' : issue.validation === 'url' ? 'Informe uma URL válida.' : 'Formato inválido.' };
    default:
      return { message: ctx.defaultError };
  }
};

/** Valida a entrada e devolve o valor tipado, ou lança 422 com uma mensagem por campo. */
export function validate<S extends z.ZodTypeAny>(schema: S, input: unknown): z.infer<S> {
  const r = schema.safeParse(input, { errorMap });
  if (r.success) return r.data;
  const errors: Record<string, string> = {};
  for (const issue of r.error.issues) {
    if (issue.code === 'unrecognized_keys') {
      for (const k of issue.keys) errors[k] ??= 'Campo não reconhecido.';
      continue;
    }
    errors[issue.path.length > 0 ? issue.path.join('.') : 'body'] ??= issue.message;
  }
  throw validationError(errors);
}

/** Corpo precisa ser um objeto JSON (a validação por campo cuida do resto). */
export const uuid = z.string().uuid();
