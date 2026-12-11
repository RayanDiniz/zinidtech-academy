import { z } from 'zod';
import { validationError } from './errors.ts';

/** Mensagens em português para os erros de tipo/tamanho mais comuns do Zod (retornar undefined mantém a mensagem padrão). */
const errorMap = (issue: z.core.$ZodRawIssue): string | undefined => {
  switch (issue.code) {
    case 'invalid_type':
      return issue.input === undefined ? 'Campo obrigatório.' : 'Valor inválido.';
    case 'too_small':
      if (issue.origin === 'string') return issue.minimum === 1 ? 'Campo obrigatório.' : `Informe ao menos ${String(issue.minimum)} caracteres.`;
      if (issue.origin === 'array') return `Informe ao menos ${String(issue.minimum)} item(ns).`;
      return `O valor mínimo é ${String(issue.minimum)}.`;
    case 'too_big':
      if (issue.origin === 'string') return `Use no máximo ${String(issue.maximum)} caracteres.`;
      if (issue.origin === 'array') return `Informe no máximo ${String(issue.maximum)} itens.`;
      return `O valor máximo é ${String(issue.maximum)}.`;
    case 'invalid_value':
      return `Use um destes valores: ${issue.values.map(String).join(', ')}.`;
    case 'unrecognized_keys':
      return 'Campo não reconhecido.';
    case 'invalid_format':
      return issue.format === 'uuid' || issue.format === 'guid' ? 'Identificador inválido.' : issue.format === 'url' ? 'Informe uma URL válida.' : 'Formato inválido.';
    default:
      return undefined;
  }
};

/** Valida a entrada e devolve o valor tipado, ou lança 422 com uma mensagem por campo. */
export function validate<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const r = schema.safeParse(input, { error: errorMap });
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
