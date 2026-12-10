/** Regra inicial da especificação: concluir ao menos 80% dos conteúdos OBRIGATÓRIOS para fazer a avaliação final. */
export const REQUIRED_PERCENT = 80;

export interface ProgressSummary {
  requiredTotal: number;
  requiredCompleted: number;
  /** 0 a 100, arredondado para baixo (nunca mostra 100% sem ter concluído tudo). */
  percent: number;
  requiredPercent: number;
  /** Atingiu o mínimo para a avaliação final. Com zero conteúdo obrigatório publicado, nunca. */
  eligibleForExam: boolean;
}

/** Aritmética inteira: sem erro de ponto flutuante na fronteira dos 80%. */
export function computeProgress(total: number, completed: number): ProgressSummary {
  const t = Math.max(0, Math.trunc(total));
  const c = Math.min(t, Math.max(0, Math.trunc(completed)));
  return {
    requiredTotal: t,
    requiredCompleted: c,
    percent: t === 0 ? 0 : Math.floor((c * 100) / t),
    requiredPercent: REQUIRED_PERCENT,
    eligibleForExam: t > 0 && c * 100 >= t * REQUIRED_PERCENT,
  };
}
